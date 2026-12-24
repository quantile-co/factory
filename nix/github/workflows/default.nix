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
  # Go's and uv's caches, by the variable that points each tool at it. The
  # volume check finds them through the same variables.
  languageCaches =
    lib.optionalAttrs cfg.goCaches {
      GOCACHE = "/home/runner/.cache/go-build";
      GOMODCACHE = "/home/runner/go/pkg/mod";
    }
    // lib.optionalAttrs cfg.pythonCaches {
      UV_CACHE_DIR = "/home/runner/.cache/uv";
    };
  cachePaths =
    builtins.replaceStrings
      [
        "            .turbo/cache\n"
        "  pnpm_config_store_dir: /home/runner/.cache/pnpm-store\n"
      ]
      [
        (
          "            .turbo/cache\n"
          + lib.concatMapStrings (path: "            ${path}\n") (builtins.attrValues languageCaches)
        )
        (
          "  pnpm_config_store_dir: /home/runner/.cache/pnpm-store\n"
          + lib.concatStrings (lib.mapAttrsToList (name: path: "  ${name}: ${path}\n") languageCaches)
          # uv would hard-link the venv to its cache, so a job that edits the
          # venv would edit what main's report lists.
          + lib.optionalString cfg.pythonCaches "  UV_LINK_MODE: copy\n"
        )
      ];
  # Check and Test mount the repository's volume on every branch, so their
  # templates are used as they are, plus Go's and uv's caches if asked.
  ordinaryWorkflow =
    phase: cachePaths (builtins.readFile (../../../etc/github/workflows + "/${phase}.yaml"));
  # Each Nix output goes to one cache: public repositories push to Cachix,
  # private ones to Namespace and read Cachix. Jobs that run repository code
  # hold no OIDC token: on main they leave what they built in one unsigned
  # file, and their Sign job checks, signs and pushes it.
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
  # Any branch can write the cache volume's /nix, so Worker checks it with
  # the pinned Node and source in a store under $RUNNER_TEMP, run through
  # that store's own loader and libraries. The loader still reads its cache
  # file from glibc's path under /nix, which the real glibc doesn't have, so
  # a planted one means a planted /nix. Its tunables load no code, but the
  # step clears /nix rather than run with them.
  glibc = builtins.unsafeDiscardStringContext "${x86.nodejs-slim_26.stdenv.cc.libc}";
  checkVolumeScript = workflow: ''
    tools="$RUNNER_TEMP/tools"
    ${
      substituteTools [ signTools.node ] "--store \"local?root=$tools\" "
    }${fetchSource "--store \"local?root=$tools\" "}# Node must load every library from this store, never through its
    # RUNPATH from the volume, so a failed listing fails the step.
    NIX_CONFIG="experimental-features = nix-command" "$nix" --store "local?root=$tools" \
      path-info --recursive ${signTools.node} > "$tools.closure"
    libraries=
    while read -r path; do
      libraries="$libraries$tools$path/lib:$tools$path/lib64:"
    done < "$tools.closure"
    if [ -e ${glibc}/etc/ld.so.cache ] || [ -L ${glibc}/etc/ld.so.cache ]; then
      echo "A planted loader cache is on the volume; clearing /nix."
      chmod -R u+w /nix
      rm -rf /nix/store /nix/var
    fi
    LC_ALL=C "$tools${glibc}/lib/ld-linux-x86-64.so.2" --inhibit-cache --library-path "$libraries" \
      "$tools${signTools.node}/bin/node" --openssl-config=/dev/null \
      "$tools${source}/apps/worker/src/features/${workflow}/index.ts" volume nix
  '';
  install = "      - name: Install Nix\n";
  # Steps run Worker from the Factory revision the repository pins,
  # never from its checkout: the static nix fetches that revision from GitHub,
  # checks it against its narHash and must land on exactly this store path.
  source = builtins.unsafeDiscardStringContext cfg.source.outPath;
  fetchSource = store: ''
    test "$(NIX_CONFIG="experimental-features = nix-command flakes" "$RUNNER_TEMP/nix-static" ${store}eval --raw --expr \
      '(builtins.fetchTree { type = "tarball"; url = "https://github.com/quantile-co/factory/archive/${cfg.source.rev}.tar.gz"; narHash = "${cfg.source.narHash}"; }).outPath')" = ${source}
  '';
  # Runs a Worker entry point, `<workflow>/index.ts`, from the pinned source
  # with `node`.
  runStep =
    node: entry: args:
    "${node}/bin/node ${source}/apps/worker/src/features/${entry}${
      lib.optionalString (args != "") " ${args}"
    }\n";
  # Every job that mounts the volume's /nix checks it before installing Nix.
  # Then it checks the pnpm, Turbo, Go and uv caches against main's signed
  # list with pinned Node and nsc and the pinned Worker, before anything
  # reads them.
  checkVolume =
    workflow: source:
    if lib.hasInfix "nscloud-cache-action" source && lib.hasInfix "            /nix\n" source then
      assert lib.length (lib.splitString install source) == 2;
      builtins.replaceStrings
        [ install ]
        [
          (
            indent 6 ''
              - name: Check the cache volume
                env:
                  QUANTILE_FACTORY_TRUSTED_KEYS: ${lib.concatStringsSep " " trustedKeys}
                run: |
              ${indent 4 (fetchStaticNix + checkVolumeScript workflow)}
              - name: Check the caches
                env:
                  QUANTILE_FACTORY_PUBLIC_KEY: ${value nixcache.publicKey}
                  QUANTILE_FACTORY_NSC: ${signTools.nsc}/bin/nsc
                run: |
                  # The volume check may leave /nix empty; without /nix/var/nix the
                  # static nix would use a store under the home directory instead.
                  mkdir -p /nix/var/nix
              ${
                indent 4 (
                  substituteTools [
                    signTools.node
                    signTools.nsc
                  ] ""
                )
              }${indent 4 (fetchSource "")}${indent 4 (runStep signTools.node "${workflow}/index.ts" "volume")}''
            + "\n"
            + install
          )
        ]
        source
    else
      source;
  # Substitutes exactly these store paths with signature checks, using the
  # static nix at $RUNNER_TEMP/nix-static.
  substituteTools = tools: store: ''
    # shellcheck disable=SC2086 # The tools are a list of store paths.
    NIX_CONFIG="experimental-features = nix-command" "$RUNNER_TEMP/nix-static" ${store}build --no-link \
      --option substituters 'https://cache.nixos.org https://quantile-co.cachix.org' \
      --option trusted-public-keys 'cache.nixos.org-1:6NCHdD59X431o0gWypbMrAURkbJ16ZPMQFGspcDShjY= quantile-co.cachix.org-1:OM+kQzUqP3Ija8QQMUxvQNs97u6PB5/s83ZJe7c9WIQ=' \
      --option require-sigs true ${lib.concatStringsSep " " tools}
  '';
  # Jobs in the sign and push environments run no actions: they fetch the static nix,
  # substitute exactly these store paths with signature checks, and fetch
  # the pinned source.
  installTools = tools: ''
        - name: Install pinned tools
          run: |
    ${indent 8 fetchStaticNix}        sudo install -d -o "$(id -u)" -g "$(id -g)" /nix /nix/var /nix/var/nix
    ${indent 8 (substituteTools tools "")}${indent 8 (fetchSource "")}'';
  signJob =
    workflow: job:
    indent 2 ''
      # It runs no repository code: it fetches pinned tools by hash, then
      # fetches the code job's unsigned file from Namespace, checks it against
      # the SHA-256 the code job reported, and signs and pushes it.
      sign:
        name: Sign
        needs: ${job}
        if: github.ref == 'refs/heads/main'
        # Only main may use this environment, and only its tokens unlock the
        # signing key, so a branch that drops the if still can't sign.
        environment:
          name: sign
          deployment: false
        # Every Sign in the repository runs one at a time, and none is cancelled,
        # so each one reads the cache list the last one wrote.
        concurrency:
          group: main
          cancel-in-progress: false
          queue: max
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
              QUANTILE_FACTORY_UNSIGNED_SHA256: ''${{ needs.${job}.outputs.unsigned }}
              QUANTILE_FACTORY_NSC: ${signTools.nsc}/bin/nsc
              QUANTILE_FACTORY_NIXCACHE: ${
                if namespaceNix then "${signTools.nixcache}/bin/nixcache" else "\"\""
              }
              QUANTILE_FACTORY_NIX_CACHE: ${cfg.nixCache}
              QUANTILE_FACTORY_PUBLIC_KEY: ${value nixcache.publicKey}
              QUANTILE_FACTORY_SIGNING_VAULT_OBJECT: ${value nixcache.signingSecret}
              QUANTILE_FACTORY_NAMESPACE_TENANT: ${value nixcache.tenant}
              QUANTILE_FACTORY_CACHIX_CACHE: ''${{ github.repository_owner }}
              QUANTILE_FACTORY_CACHIX_VAULT_OBJECT: sec_b5pvt4t10o
            run: ${runStep signTools.node "${workflow}/index.ts" "sign"}'';
  # Build's Push jobs push what Sign handed over, in the push environment,
  # with pinned tools and the pinned Worker's Build entry point alone.
  pushStep = target: env: ''
        - name: Push
          env:
            QUANTILE_FACTORY_PUSH_HASHES: ''${{ needs.sign.outputs.push }}
    ${indent 8 env}      run: ${runStep signTools.npm "build/index.ts" "push ${target}"}'';
  pushJobs =
    lib.optionalString (cfg.build.npm.package != null) (
      "\n"
      + indent 2 ''
        # npm trusted publishing accepts only GitHub-hosted runners. Namespace
        # and npm accept this job's OIDC token only from the push environment,
        # and its Namespace token may only read Sign's npm output.
        push-npm:
          name: Push > npm
          needs: sign
          if: github.ref == 'refs/heads/main'
          environment:
            name: push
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
          QUANTILE_FACTORY_NSC: ${signTools.nsc}/bin/nsc
          QUANTILE_FACTORY_NPM: ${signTools.npm}/bin/npm
          QUANTILE_FACTORY_NPM_PACKAGE: ${value cfg.build.npm.package}
          QUANTILE_FACTORY_NAMESPACE_TENANT: ${value nixcache.tenant}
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
            name: push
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
          QUANTILE_FACTORY_NSC: ${signTools.nsc}/bin/nsc
          QUANTILE_FACTORY_SKOPEO: ${signTools.skopeo}/bin/skopeo
          # Public identifiers, not credentials.
          QUANTILE_FACTORY_VERCEL_TEAM_ID: ${cfg.build.vcr.teamId}
          QUANTILE_FACTORY_VERCEL_TEAM_SLUG: ${cfg.build.vcr.teamSlug}
          QUANTILE_FACTORY_VERCEL_PROJECT: ${cfg.build.vcr.project}
        ''}''
    )
    + lib.optionalString (cfg.build.ghcr != { }) (
      "\n"
      + indent 2 ''
        # Mounts no volume: the runner's Namespace identity reads Sign's
        # output, and the job token, which may write only this repository's
        # packages, pushes it to ghcr.io.
        push-ghcr:
          name: Push > ghcr
          needs: sign
          if: github.ref == 'refs/heads/main'
          environment:
            name: push
            deployment: false
          runs-on: namespace-profile-factory-4x8
          permissions:
            contents: read
            checks: read
            packages: write # Pushes the public images to ghcr.io.
          timeout-minutes: 20
          steps:
        ${installTools [
          signTools.npm
          signTools.nsc
          signTools.skopeo
        ]}
        ${pushStep "ghcr" ''
          GH_TOKEN: ''${{ github.token }}
          QUANTILE_FACTORY_NSC: ${signTools.nsc}/bin/nsc
          QUANTILE_FACTORY_SKOPEO: ${signTools.skopeo}/bin/skopeo
        ''}''
    );
  value = builtins.toJSON;
  # What Build packs for its Push jobs.
  buildArgs = lib.concatStringsSep " " (
    lib.optionals (cfg.build.npm.directory != null) [
      "--npm"
      (lib.escapeShellArg cfg.build.npm.directory)
    ]
    ++ lib.concatLists (
      lib.mapAttrsToList (name: installable: [
        "--daemon"
        (lib.escapeShellArg "${name}=${installable}")
      ]) (if cfg.build.vcr == null then { } else cfg.build.vcr.daemons)
    )
    ++ lib.concatLists (
      lib.mapAttrsToList (name: file: [
        "--ghcr"
        (lib.escapeShellArg "${name}=${file}")
      ]) cfg.build.ghcr
    )
  );
  cacheJob =
    workflow: source:
    let
      # The template runs the repository's own script; the workflow runs
      # Worker's entry point for it from the pinned source, which runs that
      # script with the workflow caches.
      task = "exec . pnpm run ${workflow}\n";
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
    # Sign signs every repository's Turbo artifacts, and the Namespace Nix
    # cache's paths too.
    assert lib.assertMsg (
      nixcache.publicKey != "" && nixcache.signingSecret != "" && (namespaceNix -> nixcache.tenant != "")
    ) "Sign needs nixcache.publicKey and signingSecret, and the Namespace Nix cache its tenant";
    assert lib.assertMsg (marker != null) "Workflow task environment changed";
    assert lib.assertMsg (
      lib.length (lib.splitString task source) == 2
    ) "Workflow task command changed";
    assert lib.assertMsg (
      lib.length (lib.splitString timeout source) == 2
    ) "Workflow job timeout changed";
    # Every repository uses the Namespace Turbo cache: the wrapper issues a
    # short-lived Turbo token from the runner's identity, so no job references
    # a stored TURBO_TOKEN.
    builtins.replaceStrings
      [
        marker
        task
        "          TURBO_CACHE: local:rw\n"
        timeout
      ]
      [
        (
          lib.replaceStrings [ "        env:\n" ] [ "        id: task\n        env:\n" ] marker
          + "          QUANTILE_FACTORY_NIX_CACHE: ${cfg.nixCache}\n"
          # Tasks read remote Turbo only with the key that verifies it.
          + "          QUANTILE_FACTORY_PUBLIC_KEY: ${value nixcache.publicKey}\n"
          + "          QUANTILE_FACTORY_UNSIGNED_DIR: ${unsignedDir}\n"
        )
        "exec . ${runStep signTools.node "${workflow}/index.ts" (if build then buildArgs else "")}"
        ""
        # On main, the code job passes Sign its unsigned file's SHA-256.
        (timeout + "    outputs:\n      unsigned: \${{ steps.task.outputs.unsigned }}\n")
      ]
      source
    + "\n"
    + signJob workflow (if build then "build" else "all")
    + lib.optionalString build pushJobs;
in
{
  options.quantile-co.factory.github.workflows = {
    audit.configFile = lib.mkOption {
      type = lib.types.path;
      default = builtins.toFile "audit.yaml" (
        # The template runs Audit from its checkout; the workflow checks out
        # nothing and runs it from the pinned source with pinned Node.
        builtins.replaceStrings
          [
            "      - name: Update the tracking issue\n"
            "        run: node apps/worker/src/features/audit/index.ts code-quality\n"
          ]
          [
            (indent 2 (installTools [ signTools.node ]) + "      - name: Update the tracking issue\n")
            "        run: ${runStep signTools.node "audit/index.ts" "code-quality"}"
          ]
          (builtins.readFile ../../../etc/github/workflows/audit.yaml)
      );
      description = "Nightly Audit workflow, one job per audit; Code Quality keeps one issue tracking open Standard findings.";
    };
    renovate.configFile = lib.mkOption {
      type = lib.types.path;
      default = builtins.toFile "renovate.yaml" (
        # The template runs Renovate from its checkout; the workflow runs it
        # from the pinned source with the pinned Node the cache step fetched.
        builtins.replaceStrings
          [ "        run: node apps/worker/src/features/renovate/index.ts\n" ]
          [ "        run: ${runStep signTools.node "renovate/index.ts" ""}" ]
          (checkVolume "renovate" (builtins.readFile ../../../etc/github/workflows/renovate.yaml))
      );
      description = "Scheduled Renovate workflow; it needs the flake's renovate package and .github/renovate.json, and runs as the workflow's job token on the factory-4x8 runner profile.";
    };
    nixCache = lib.mkOption {
      type = lib.types.enum [
        "cachix"
        "namespace"
      ];
      default = "cachix";
      description = "Where Sign publishes the Nix outputs of Check, Test and Build. Public repositories use cachix. Private repositories use namespace: Sign signs and publishes to the Namespace cache only, and every job reads it and Cachix; it needs nixcache.publicKey, tenant and signingSecret.";
    };
    source = lib.mkOption {
      type = lib.types.attrs;
      example = lib.literalExpression "inputs.factory";
      description = "The Factory flake input the repository pins, with its rev and narHash. Workflow steps fetch that revision and run its Worker, apps/worker; Factory pins an earlier revision of itself the same way.";
    };
    goCaches = lib.mkOption {
      type = lib.types.bool;
      default = false;
      description = "Mount Go caches in Check and Test jobs that run Go outside Nix builds.";
    };
    pythonCaches = lib.mkOption {
      type = lib.types.bool;
      default = false;
      description = "Mount uv's package cache in Check and Test jobs that install Python packages with uv. The volume check keeps only entries main's signed list names; bytecode and tool caches stay out of the volume.";
    };
    check.configFile = lib.mkOption {
      type = lib.types.path;
      default = builtins.toFile "check.yaml" (
        cacheJob "check" (checkVolume "check" (ordinaryWorkflow "check"))
      );
      description = "Check workflow.";
    };
    test.configFile = lib.mkOption {
      type = lib.types.path;
      default = builtins.toFile "test.yaml" (
        cacheJob "test" (checkVolume "test" (ordinaryWorkflow "test"))
      );
      description = "Test workflow.";
    };
    build = {
      npm.package = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        example = "@quantile-co/factory";
        description = "npm package Build's Push > npm stages with `npm stage publish` through trusted publishing, for a package maintainer to approve with 2FA. Build packs it from npm.directory.";
      };
      npm.directory = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        example = "packages/shared";
        description = "Directory, relative to the repository root, of the package Build packs for Push > npm.";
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
              daemons = lib.mkOption {
                type = lib.types.attrsOf lib.types.str;
                default = { };
                example = {
                  worker = ".#worker-image";
                };
                description = "Daemon images Build builds for Push > VCR: image name under the project, mapped to the Nix installable that builds its archive.";
              };
            };
          }
        );
        default = null;
        description = "Vercel project Build's Push > VCR pushes daemon images to, tagged with the main revision, through registry-only OIDC. Build builds the images listed in daemons. An owner releases by pushing the revision to `production`.";
      };
      ghcr = lib.mkOption {
        type = lib.types.attrsOf lib.types.nonEmptyStr;
        default = { };
        example = {
          factory-web = ".#web-image";
        };
        description = "Public images Build's Push > ghcr pushes to ghcr.io under the repository owner, tagged with the main revision and latest: package name mapped to the Nix installable that builds its archive, such as `.#web-image`. An owner makes each package public once, after its first push.";
      };
      configFile = lib.mkOption {
        type = lib.types.path;
        default = builtins.toFile "build.yaml" (
          cacheJob "build" (checkVolume "build" (builtins.readFile ../../../etc/github/workflows/build.yaml))
        );
        description = "Build workflow: a build job without an OIDC token, then Sign, then one Push job per enabled registry.";
      };
    };
  };
}
