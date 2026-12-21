{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.quantile-co.factory.github.workflows;
  indent =
    spaces: value:
    lib.concatMapStrings (
      line: (if line == "" then "" else lib.concatStrings (lib.replicate spaces " ") + line) + "\n"
    ) (lib.splitString "\n" (lib.removeSuffix "\n" value));
  goCachePaths =
    source:
    if cfg.goCaches then
      builtins.replaceStrings
        [ "            .turbo/cache\n" ]
        [
          "            .turbo/cache\n            /home/runner/.cache/go-build\n            /home/runner/go/pkg/mod\n"
        ]
        source
    else
      source;
  # Native ordinary workflows are public-safe. Only the internal opt-in adds
  # a workspace volume. Neither ordinary job publishes.
  ordinaryWorkflow =
    phase:
    let
      source = builtins.readFile (../../../etc/github/workflows + "/${phase}.yaml");
      check = phase == "check";
      # Check runs only on pushes and dispatches, so it needs no admission;
      # internal Test also runs from branches.
      admission = lib.optionalString (
        !check
      ) "    if: github.event_name == 'workflow_dispatch' && github.ref_type == 'branch'\n";
      gate =
        if check then
          "    name: All\n"
        else
          "    if: github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'\n";
      install = "      - name: Install Nix\n";
      volume = indent 6 ''
        - name: Mount workflow caches
          uses: namespacelabs/nscloud-cache-action@1124a6f3ce44e5cf84cc22111530961f4d2a15f9 # v1
          with:
            path: |
              /nix
              /home/runner/.cache/pnpm-store
              .turbo/cache
            spacectl-version: 0.12.3
            spacectl-system-binary: ignore
      '';
    in
    if cfg.context == "public" then
      source
    else
      assert lib.all (marker: lib.length (lib.splitString marker source) == 2) [
        gate
        install
      ];
      builtins.replaceStrings
        [ gate install ]
        [
          ((lib.optionalString check gate) + admission)
          ((goCachePaths volume) + "\n" + install)
        ]
        source;
  # Each Nix output goes to one cache: public repositories push to Cachix,
  # private ones to Namespace and read Cachix. Jobs that run repository code
  # hold no OIDC token: on main they leave what they built in one archive,
  # and their Sign job checks, signs and pushes it.
  nixcache = config.quantile-co.factory.nixcache;
  namespaceNix = cfg.nixCache == "namespace";
  unsignedDir = "\${{ github.ref == 'refs/heads/main' && format('{0}/unsigned', runner.temp) || '' }}";
  # Runners are x86_64-linux, whatever system evaluates the flake.
  x86 = import pkgs.path {
    system = "x86_64-linux";
    config.allowUnfree = true;
  };
  # The workflow names their store paths, which Sign substitutes with
  # signature checks; it never evaluates or builds them.
  signTools = builtins.mapAttrs (_: builtins.unsafeDiscardStringContext) {
    node = "${x86.nodejs-slim_26}";
    # npm ships with the full Node; Push > npm stages with it.
    npm = "${x86.nodejs_26}";
    nsc = "${x86.namespace-cli}";
    skopeo = "${x86.skopeo}";
    nixcache = "${(lib.evalModules {
      specialArgs.pkgs = x86;
      modules = [ ../../nixcache ];
    }).config.quantile-co.factory.nixcache.package
    }";
  };
  # A statically linked Nix, so nothing on the runner decides what Sign runs.
  # cache.nixos.org serves it content-addressed: the NAR of
  # /nix/store/9yvags5yan7gyfxn3c8czilbbvmxagwr-nix-static-x86_64-unknown-linux-musl-2.35.7
  # (Hydra build 357404090), whose bin/nix starts at byte 400.
  staticNix = {
    url = "https://cache.nixos.org/nar/1pk5cis2zf32vj15w07lb7sjcr2rlyb0sfm3yzyf464j0fbyn1n8.nar.zst";
    narSha256 = "81d37bc383753956b78fd8b415bd8bd650f3f99d85c3c9305bf2bc975044820a";
    offset = 400;
    size = 38282248;
    sha256 = "56279d3f133cd7175da9913fbbffffdc6895a9d2a24b91544f8f690f25cb764f";
  };
  # Readers trust these keys alone; the volume check keeps only what they signed.
  trustedKeys = [
    "cache.nixos.org-1:6NCHdD59X431o0gWypbMrAURkbJ16ZPMQFGspcDShjY="
    "quantile-co.cachix.org-1:OM+kQzUqP3Ija8QQMUxvQNs97u6PB5/s83ZJe7c9WIQ="
  ]
  ++ lib.optional (nixcache.publicKey != "") nixcache.publicKey;
  # Leaves the static nix at $nix, outside /nix.
  fetchStaticNix = ''
    nix="$RUNNER_TEMP/nix-static"
    curl -fsSL --retry 3 ${staticNix.url} -o "$nix.nar.zst"
    echo "${staticNix.narSha256}  $nix.nar.zst" | sha256sum --check --strict
    zstd -dc "$nix.nar.zst" | tail -c +${
      toString (staticNix.offset + 1)
    } | head -c ${toString staticNix.size} > "$nix"
    echo "${staticNix.sha256}  $nix" | sha256sum --check --strict
    chmod +x "$nix"
  '';
  # Any branch can write the cache volume, including its nix, its database and
  # its profiles, so the check runs only the static nix, configured from this
  # script alone. It keeps a path only if a trusted key signed it or its
  # content matches its content address, deletes every other path with
  # everything that refers to it, and removes store entries the database
  # doesn't list, so the installer can't adopt a planted copy of itself.
  checkVolumeScript = ''
    root=''${NIX_VOLUME_ROOT:-}
    work=$(mktemp -d)
    trap 'rm -rf "$work"' EXIT
    ln -s "$nix" "$work/nix-store"
    unset NIX_REMOTE NIX_STORE_DIR NIX_STATE_DIR NIX_LOG_DIR NIX_DAEMON_SOCKET_PATH
    export NIX_CONF_DIR=$work NIX_USER_CONF_FILES=$work/none XDG_CONFIG_HOME=$work XDG_CACHE_HOME=$work
    export NIX_CONFIG="experimental-features = nix-command
    trusted-public-keys = $NIX_TRUSTED_PUBLIC_KEYS
    substituters =
    build-users-group =
    sandbox = false"
    store="local?root=$root/"
    n() { "$nix" --store "$store" "$@"; }
    # Store paths are read-only, so make them writable before removing them.
    clear() {
      chmod -R u+w "$root/nix"
      find "$root/nix" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
    }
    # Profiles and GC roots could point the installer at an old path; the
    # rest is disposable.
    rm -rf "$root/nix/var/nix/profiles" "$root/nix/var/nix/gcroots" \
      "$root/nix/var/nix/temproots" "$root/nix/store/.links"
    if [ ! -f "$root/nix/var/nix/db/db.sqlite" ]; then
      echo "No Nix database on the volume; clearing /nix."
      clear
      exit 0
    fi
    # verify checks contents and signatures, but trusts any path that claims a
    # content address, so check each claim's hash too.
    n store verify --all --sigs-needed 1 2> "$work/verify.log" || true
    sed -nE "s#^.*path '(/nix/store/[^']*)' (was modified|is untrusted).*#\1#p" \
      "$work/verify.log" > "$work/bad"
    n path-info --all --json --json-format 2 > "$work/info.json"
    ca_check=$(cat <<'NIX'
    let
      root = builtins.getEnv "ROOT";
      data = (builtins.fromJSON (builtins.readFile (builtins.getEnv "INFO"))).info;
      sri = path: builtins.convertHash {
        hash = builtins.hashFile "sha256" path;
        hashAlgo = "sha256";
        toHashFormat = "sri";
      };
      ok = name: value:
        let path = root + "/nix/store/" + name;
        in if value.ca.method == "nar" then value.ca.hash == value.narHash
        else builtins.elem value.ca.method [ "flat" "text" ]
          && builtins.readFileType path == "regular" && sri path == value.ca.hash;
      bad = builtins.filter (name: data.''${name} != null && data.''${name}.ca != null
        && !ok name data.''${name}) (builtins.attrNames data);
    in builtins.concatStringsSep "" (map (name: "/nix/store/" + name + "\n") bad)
    NIX
    )
    ROOT=$root INFO=$work/info.json n eval --impure --raw --expr "$ca_check" >> "$work/bad"
    sort -u "$work/bad" -o "$work/bad"
    if [ -s "$work/bad" ]; then
      echo "Deleting $(wc -l < "$work/bad") untrusted paths and every path that refers to them:"
      sed 's/^/  /' "$work/bad"
      xargs "$work/nix-store" --store "$store" --query --referrers-closure < "$work/bad" |
        sort -u > "$work/delete"
      xargs "$nix" --store "$store" store delete --ignore-liveness < "$work/delete" > /dev/null
    fi
    # The installer copies a path only if it's missing, so remove every store
    # entry the database doesn't list, and anything else under /nix.
    n path-info --all | sed 's|^/nix/store/||' | sort > "$work/valid"
    find "$root/nix/store" -mindepth 1 -maxdepth 1 -printf '%f\n' | sort |
      comm -23 - "$work/valid" | sed "s|^|$root/nix/store/|" > "$work/untracked"
    xargs -r chmod -R u+w < "$work/untracked"
    xargs -r rm -rf < "$work/untracked"
    find "$root/nix" -mindepth 1 -maxdepth 1 ! -name store ! -name var -exec rm -rf {} +
    # Anything still failing means the store can't be trusted at all.
    if ! n store verify --all --sigs-needed 1 2> "$work/verify.log" ||
      grep -Eq "was modified|is untrusted|^error" "$work/verify.log"; then
      echo "The Nix store on the volume still fails verification; clearing /nix:"
      grep -E "was modified|is untrusted|^error" "$work/verify.log" || true
      clear
      exit 0
    fi
    echo "Nix store on the volume verified: $(wc -l < "$work/valid") paths kept."
  '';
  install = "      - name: Install Nix\n";
  # Every job that mounts the volume's /nix checks it before installing Nix.
  checkVolume =
    source:
    if lib.hasInfix "nscloud-cache-action" source && lib.hasInfix "            /nix\n" source then
      assert lib.length (lib.splitString install source) == 2;
      builtins.replaceStrings
        [ install ]
        [
          (
            indent 6 ''
              - name: Check the cache volume
                env:
                  NIX_TRUSTED_PUBLIC_KEYS: ${lib.concatStringsSep " " trustedKeys}
                run: |
              ${indent 4 (fetchStaticNix + checkVolumeScript)}''
            + "\n"
            + install
          )
        ]
        source
    else
      source;
  # Jobs in the main environment run no actions: they fetch the static nix,
  # then substitute exactly these store paths with signature checks.
  installTools = tools: ''
        - name: Install pinned tools
          env:
            TOOLS: ${lib.concatStringsSep " " tools}
          run: |
    ${indent 8 fetchStaticNix}        sudo install -d -o "$(id -u)" -g "$(id -g)" /nix /nix/var /nix/var/nix
            # shellcheck disable=SC2086 # TOOLS is a list of store paths.
            NIX_CONFIG="experimental-features = nix-command" "$nix" build --no-link \
              --option substituters 'https://cache.nixos.org https://quantile-co.cachix.org' \
              --option trusted-public-keys 'cache.nixos.org-1:6NCHdD59X431o0gWypbMrAURkbJ16ZPMQFGspcDShjY= quantile-co.cachix.org-1:OM+kQzUqP3Ija8QQMUxvQNs97u6PB5/s83ZJe7c9WIQ=' \
              --option require-sigs true $TOOLS
  '';
  signJob =
    job:
    indent 2 ''
      # It runs no repository code: it fetches pinned tools by hash, then
      # fetches the code job's archive from Namespace, checks it against the
      # SHA-256 the code job reported, and signs and pushes it.
      sign:
        name: Sign
        needs: ${job}
        if: github.ref == 'refs/heads/main'
        # Only main may use this environment, and only its tokens unlock the
        # signing key, so a branch that drops the if still can't sign.
        environment:
          name: main
          deployment: false
        # Every Sign in the repository runs one at a time, and none is cancelled.
        concurrency:
          group: main
          cancel-in-progress: false
        # A raw runner, so it mounts no shared cache volume.
        runs-on: nscloud-ubuntu-24.04-amd64-2x4
        permissions:
          contents: read
          id-token: write
        timeout-minutes: 20
        outputs:
          push: ''${{ steps.sign.outputs.push }}
        steps:
      ${installTools (
        [
          signTools.node
          signTools.nsc
        ]
        ++ lib.optional namespaceNix signTools.nixcache
      )}
          - name: Sign and push
            id: sign
            env:
              ARCHIVE_SHA256: ''${{ needs.${job}.outputs.archive }}
              SIGN_NSC: ${signTools.nsc}/bin/nsc
              SIGN_NIXCACHE: ${if namespaceNix then "${signTools.nixcache}/bin/nixcache" else "\"\""}
              NIX_CACHE_PROVIDER: ${cfg.nixCache}
              NIX_CACHE_PUBLIC_KEY: ${value nixcache.publicKey}
              NIX_CACHE_SIGNING_SECRET: ${value nixcache.signingSecret}
              NAMESPACE_TENANT: ${value nixcache.tenant}
              TURBO_TEAM: main
              CACHIX_CACHE: ''${{ github.repository_owner }}
              CACHIX_VAULT_OBJECT: sec_b5pvt4t10o
            run: |
              mkdir "$RUNNER_TEMP/sign"
              cat > "$RUNNER_TEMP/sign/unsigned.ts" <<'UNSIGNED'
      ${indent 8 (builtins.readFile ../../../packages/namespace/src/unsigned.ts)}        UNSIGNED
              cat > "$RUNNER_TEMP/sign/sign.ts" <<'SIGN'
      ${indent 8 (builtins.readFile ../../../packages/namespace/src/sign.ts)}        SIGN
              ${signTools.node}/bin/node "$RUNNER_TEMP/sign/sign.ts"
    '';
  # Build's Push jobs push what Sign handed over, in the main environment,
  # with pinned tools and push.ts alone.
  pushStep = target: env: ''
        - name: Push
          env:
            PUSH_HASHES: ''${{ needs.sign.outputs.push }}
    ${indent 8 env}      run: |
            cat > "$RUNNER_TEMP/push.ts" <<'PUSH'
    ${indent 8 (builtins.readFile ../../../packages/namespace/src/push.ts)}        PUSH
            ${signTools.npm}/bin/node "$RUNNER_TEMP/push.ts" ${target}
  '';
  pushJobs =
    lib.optionalString (cfg.build.npm.package != null) (
      "\n"
      + indent 2 ''
        # npm trusted publishing accepts only GitHub-hosted runners. Namespace
        # and npm accept this job's OIDC token only from the main environment,
        # and its Namespace token may only read Sign's npm output.
        push-npm:
          name: Push > npm
          needs: sign
          if: github.ref == 'refs/heads/main'
          environment:
            name: main
            deployment: false
          runs-on: ubuntu-24.04
          permissions:
            contents: read
            checks: read
            id-token: write # npm trusted publishing allows this workflow to stage only.
          timeout-minutes: 15
          steps:
        ${installTools [
          signTools.npm
          signTools.nsc
        ]}
        ${pushStep "npm" ''
          GH_TOKEN: ''${{ github.token }}
          PUSH_NSC: ${signTools.nsc}/bin/nsc
          PUSH_NPM: ${signTools.npm}/bin/npm
          NPM_PACKAGE: ${value cfg.build.npm.package}
          NAMESPACE_TENANT: ${value nixcache.tenant}
        ''}''
    )
    + lib.optionalString (cfg.build.vcr != null) (
      "\n"
      + indent 2 ''
        # Mounts no volume and holds only the registry token: the runner's
        # Namespace identity reads Sign's output, and its OIDC token becomes a
        # registry-only Vercel token. An owner releases by pushing the
        # revision to production.
        push-vcr:
          name: Push > VCR
          needs: sign
          if: github.ref == 'refs/heads/main'
          environment:
            name: main
            deployment: false
          runs-on: namespace-profile-factory-4x8
          permissions:
            contents: read
            id-token: write # Exchanged for a registry-only Vercel token.
          timeout-minutes: 20
          steps:
        ${installTools [
          signTools.npm
          signTools.nsc
          signTools.skopeo
        ]}
        ${pushStep "vcr" ''
          PUSH_NSC: ${signTools.nsc}/bin/nsc
          PUSH_SKOPEO: ${signTools.skopeo}/bin/skopeo
          # Public identifiers, not credentials.
          VERCEL_TEAM_ID: ${cfg.build.vcr.teamId}
          VERCEL_TEAM_SLUG: ${cfg.build.vcr.teamSlug}
          VERCEL_PROJECT: ${cfg.build.vcr.project}
        ''}''
    );
  value = builtins.toJSON;
  cacheJob =
    source:
    let
      marker = lib.findFirst (value: lib.hasInfix value source) null (
        map (name: "      - name: ${name}\n        env:\n") [
          "Run checks"
          "Run checks, then tests"
          "Build"
        ]
      );
      build = lib.hasInfix "      - name: Build\n" source;
      timeout = "    timeout-minutes: 30\n";
    in
    assert lib.assertMsg (
      namespaceNix -> cfg.turboCache == "namespace"
    ) "The Namespace Nix cache needs the Namespace Turbo cache";
    assert lib.assertMsg (
      !namespaceNix || nixcache.publicKey != "" && nixcache.tenant != "" && nixcache.signingSecret != ""
    ) "Namespace Nix cache needs nixcache.publicKey, tenant and signingSecret";
    assert lib.assertMsg (marker != null) "Workflow task environment changed";
    assert lib.assertMsg (
      lib.length (lib.splitString timeout source) == 2
    ) "Workflow job timeout changed";
    # With the Namespace Turbo cache, the wrapper issues a short-lived Turbo
    # token from the runner's identity, so no job references a stored
    # TURBO_TOKEN.
    builtins.replaceStrings
      [
        marker
        "direnv exec . pnpm run check\n"
        "          TURBO_CACHE: local:rw\n"
        timeout
      ]
      [
        (
          lib.replaceStrings [ "        env:\n" ] [ "        id: task\n        env:\n" ] marker
          + "          NIX_CACHE_PROVIDER: ${cfg.nixCache}\n"
          # Tasks read remote Turbo only with the key that verifies it.
          + lib.optionalString (
            cfg.turboCache == "namespace"
          ) "          NIX_CACHE_PUBLIC_KEY: ${value nixcache.publicKey}\n"
          + "          QUANTILE_CACHE_UNSIGNED_DIR: ${unsignedDir}\n"
          + lib.optionalString namespaceNix (
            "          NIX_CACHE_TENANT: ${value nixcache.tenant}\n"
            + "          NIX_CACHE_SIGNING_SECRET: ${value nixcache.signingSecret}\n"
          )
        )
        "direnv exec . pnpm run github:check\n"
        ""
        # On main, the code job passes Sign its archive's SHA-256.
        (timeout + "    outputs:\n      archive: \${{ steps.task.outputs.archive }}\n")
      ]
      source
    + "\n"
    + signJob (if build then "build" else "all")
    + lib.optionalString build pushJobs;
in
{
  options.quantile-co.factory.github.workflows = {
    context = lib.mkOption {
      type = lib.types.enum [
        "public"
        "internal"
      ];
      default = "public";
      description = "Ordinary CI trust context. Internal repositories opt into ordinary cache reads without a GitHub environment; platform admission and runner isolation are separate requirements.";
    };
    github.configFile = lib.mkOption {
      type = lib.types.path;
      default = builtins.toFile "github.yaml" (
        checkVolume (builtins.readFile ../../../etc/github/workflows/github.yaml)
      );
      description = "Scheduled GitHub workflow, one job per GitHub housekeeping task; Code Quality keeps one issue tracking open Standard findings.";
    };
    renovate.configFile = lib.mkOption {
      type = lib.types.path;
      default = builtins.toFile "renovate.yaml" (
        checkVolume (builtins.readFile ../../../etc/github/workflows/renovate.yaml)
      );
      description = "Scheduled Renovate workflow; it needs the flake's renovate package and .github/renovate.json, and runs as the workflow's job token on the factory-4x8 runner profile.";
    };
    nixCache = lib.mkOption {
      type = lib.types.enum [
        "cachix"
        "namespace"
      ];
      default = "cachix";
      description = "Where every Check/Test/Build job publishes Nix outputs. Public repositories use cachix. Private repositories use namespace: they sign and publish to the Namespace cache only and read Cachix; it needs nixcache.publicKey, tenant and signingSecret.";
    };
    turboCache = lib.mkOption {
      type = lib.types.enum [
        "local"
        "namespace"
      ];
      default = if cfg.nixCache == "namespace" then "namespace" else "local";
      description = "Remote Turbo cache. namespace gives every Check/Test/Build task a short-lived Namespace Turbo token from the runner's identity through the github:check, github:test and github:build tasks; the namespace Nix cache requires it.";
    };
    goCaches = lib.mkOption {
      type = lib.types.bool;
      default = false;
      description = "Mount Go caches in internal Check and Test jobs that run Go outside Nix builds.";
    };
    check.configFile = lib.mkOption {
      type = lib.types.path;
      default = builtins.toFile "check.yaml" (cacheJob (checkVolume (ordinaryWorkflow "check")));
      description = "Check workflow.";
    };
    test.configFile = lib.mkOption {
      type = lib.types.path;
      default = builtins.toFile "test.yaml" (cacheJob (checkVolume (ordinaryWorkflow "test")));
      description = "Test workflow.";
    };
    build = {
      npm.package = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        example = "@quantile-co/factory";
        description = "npm package Build's Push > npm stages with `npm stage publish` through trusted publishing, for a package maintainer to approve with 2FA. The repository's github:build script packs it with `factory-github build --npm <directory>`.";
      };
      vcr = lib.mkOption {
        type = lib.types.nullOr (
          lib.types.submodule {
            options = {
              teamId = lib.mkOption {
                type = lib.types.strMatching "team_[A-Za-z0-9]+";
                description = "Vercel team ID, a public identifier.";
              };
              teamSlug = lib.mkOption {
                type = lib.types.strMatching "[a-z0-9]([a-z0-9-]{0,46}[a-z0-9])?";
                description = "Vercel team slug.";
              };
              project = lib.mkOption {
                type = lib.types.strMatching "[a-z0-9]([a-z0-9-]{0,46}[a-z0-9])?";
                description = "Vercel project whose registry receives the daemon images.";
              };
            };
          }
        );
        default = null;
        description = "Vercel project Build's Push > VCR pushes daemon images to, tagged with the main revision, through registry-only OIDC. The repository's github:build script builds them with `factory-github build --daemon <name>=<installable>`. An owner releases by pushing the revision to `production`.";
      };
      configFile = lib.mkOption {
        type = lib.types.path;
        default = builtins.toFile "build.yaml" (
          cacheJob (checkVolume (builtins.readFile ../../../etc/github/workflows/build.yaml))
        );
        description = "Build workflow: a build job without an OIDC token, then Sign, then one Push job per enabled registry.";
      };
    };
  };
}
