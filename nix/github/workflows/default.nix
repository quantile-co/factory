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
  # hold no OIDC token: on main they leave what they built in the stage
  # directory and the Stage job signs and pushes it.
  nixcache = config.quantile-co.factory.nixcache;
  namespaceNix = cfg.nixCache == "namespace";
  stageDir = "\${{ github.ref == 'refs/heads/main' && format('{0}/stage', runner.temp) || '' }}";
  # Runners are x86_64-linux, whatever system evaluates the flake.
  x86 = import pkgs.path {
    system = "x86_64-linux";
    config.allowUnfree = true;
  };
  # The workflow names their store paths, which Stage substitutes with
  # signature checks; it never evaluates or builds them.
  stageTools = builtins.mapAttrs (_: builtins.unsafeDiscardStringContext) {
    node = "${x86.nodejs-slim_24}";
    nsc = "${x86.namespace-cli}";
    nixcache = "${(lib.evalModules {
      specialArgs.pkgs = x86;
      modules = [ ../../nixcache ];
    }).config.quantile-co.factory.nixcache.package
    }";
  };
  # A statically linked Nix, so nothing on the runner decides what Stage runs.
  staticNix = {
    url = "https://hydra.nixos.org/build/357404090/download/2/nix";
    sha256 = "56279d3f133cd7175da9913fbbffffdc6895a9d2a24b91544f8f690f25cb764f";
  };
  stageJob = indent 2 ''
    # The only job that can mint an OIDC token. It runs no repository code: it
    # fetches pinned tools by hash, then signs and pushes what All staged.
    stage:
      name: Stage
      needs: all
      if: github.ref == 'refs/heads/main'
      # A raw runner, so it mounts no shared cache volume.
      runs-on: nscloud-ubuntu-24.04-amd64-2x4
      permissions:
        contents: read
        id-token: write
      timeout-minutes: 20
      steps:
        - name: Download what All built
          uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2
          with:
            name: stage
            path: ''${{ runner.temp }}/stage

        - name: Install pinned tools
          env:
            NIX_URL: ${staticNix.url}
            NIX_SHA256: ${staticNix.sha256}
            TOOLS: ${
              lib.concatStringsSep " " (
                [
                  stageTools.node
                  stageTools.nsc
                ]
                ++ lib.optional namespaceNix stageTools.nixcache
              )
            }
          run: |
            nix="$RUNNER_TEMP/nix-static"
            curl -fsSL --retry 3 "$NIX_URL" -o "$nix"
            echo "$NIX_SHA256  $nix" | sha256sum --check --strict
            chmod +x "$nix"
            sudo install -d -o "$(id -u)" -g "$(id -g)" /nix /nix/var /nix/var/nix
            # shellcheck disable=SC2086 # TOOLS is a list of store paths.
            NIX_CONFIG="experimental-features = nix-command" "$nix" build --no-link \
              --option substituters 'https://cache.nixos.org https://quantile-co.cachix.org' \
              --option trusted-public-keys 'cache.nixos.org-1:6NCHdD59X431o0gWypbMrAURkbJ16ZPMQFGspcDShjY= quantile-co.cachix.org-1:OM+kQzUqP3Ija8QQMUxvQNs97u6PB5/s83ZJe7c9WIQ=' \
              --option require-sigs true $TOOLS

        - name: Sign and push
          env:
            STAGE_DIR: ''${{ runner.temp }}/stage
            STAGE_NSC: ${stageTools.nsc}/bin/nsc
            STAGE_NIXCACHE: ${if namespaceNix then "${stageTools.nixcache}/bin/nixcache" else "\"\""}
            NIX_CACHE_PROVIDER: ${cfg.nixCache}
            NIX_CACHE_PUBLIC_KEY: ${value nixcache.publicKey}
            NIX_CACHE_SIGNING_SECRET: ${value nixcache.signingSecret}
            NAMESPACE_TENANT: ${value nixcache.tenant}
            TURBO_TEAM: main
            CACHIX_CACHE: ''${{ github.repository_owner }}
            CACHIX_VAULT_OBJECT: sec_b5pvt4t10o
          run: |
            ${stageTools.node}/bin/node --input-type=module-typescript - <<'STAGE'
    ${indent 8 (builtins.readFile ../../../packages/namespace/src/stage.ts)}        STAGE
  '';
  value = builtins.toJSON;
  uploadStage = indent 6 ''

    - name: Upload what this job built for Stage
      if: github.ref == 'refs/heads/main'
      uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
      with:
        name: stage
        path: ''${{ runner.temp }}/stage
        if-no-files-found: error
        retention-days: 1
  '';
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
    in
    assert lib.assertMsg (
      namespaceNix -> cfg.turboCache == "namespace"
    ) "The Namespace Nix cache needs the Namespace Turbo cache";
    assert lib.assertMsg (
      !namespaceNix || nixcache.publicKey != "" && nixcache.tenant != "" && nixcache.signingSecret != ""
    ) "Namespace Nix cache needs nixcache.publicKey, tenant and signingSecret";
    assert lib.assertMsg (marker != null) "Workflow task environment changed";
    # With the Namespace Turbo cache, the wrapper issues a short-lived Turbo
    # token from the runner's identity, so no job references a stored
    # TURBO_TOKEN.
    builtins.replaceStrings
      [
        marker
        "direnv exec . pnpm run check\n"
        "          TURBO_CACHE: local:rw\n"
      ]
      [
        (
          marker
          + "          NIX_CACHE_PROVIDER: ${cfg.nixCache}\n"
          # Tasks read remote Turbo only with the key that verifies it.
          + lib.optionalString (
            cfg.turboCache == "namespace"
          ) "          NIX_CACHE_PUBLIC_KEY: ${value nixcache.publicKey}\n"
          + "          QUANTILE_CACHE_STAGE_DIR: ${stageDir}\n"
          + lib.optionalString namespaceNix (
            "          NIX_CACHE_TENANT: ${value nixcache.tenant}\n"
            + "          NIX_CACHE_SIGNING_SECRET: ${value nixcache.signingSecret}\n"
          )
        )
        "direnv exec . pnpm run github:check\n"
        ""
      ]
      source
    # Build uploads for Stage inside its build job, ahead of its publishing jobs.
    + lib.optionalString (!build) uploadStage
    + "\n"
    + (
      if build then
        # Build's build job, not All, leaves what it built for Stage.
        builtins.replaceStrings
          [
            "The only job that can mint an OIDC token."
            "what All staged"
            "needs: all\n"
            "what All built"
          ]
          [
            "Like the publishing jobs, it can mint an OIDC token."
            "what the build job staged"
            "needs: build\n"
            "what the build job built"
          ]
          stageJob
      else
        stageJob
    );
  # Build's publishing jobs run on raw runners, so their tools are pinned
  # x86_64-linux store paths from Factory's nixpkgs, substituted from
  # cache.nixos.org, never the runner image's.
  pinned = package: builtins.unsafeDiscardStringContext (lib.getBin package).outPath;
  buildWorkflow =
    let
      source = builtins.readFile ../../../etc/github/workflows/build.yaml;
      parts = lib.splitString "\n  release:\n" source;
      buildJob = lib.elemAt parts 0;
      publishers = lib.splitString "\n  vcr:\n" (lib.elemAt parts 1);
      npmJobs = "\n  release:\n" + lib.elemAt publishers 0;
      vcrJob = "\n  vcr:\n" + lib.elemAt publishers 1;
      npm = cfg.build.npm.package != null;
      vcr = cfg.build.vcr != null;
      outputs = ''
        outputs:
              tag: ''${{ steps.build.outputs.tag }}
              file: ''${{ steps.build.outputs.file }}
              sha256: ''${{ steps.build.outputs.sha256 }}
      '';
      upload = "\n      - name: Upload the build output\n";
      generated =
        builtins.replaceStrings
          [
            "    ${outputs}"
            "        id: build\n"
          ]
          [
            (lib.optionalString npm "    ${outputs}")
            (lib.optionalString npm "        id: build\n")
          ]
          (
            if npm || vcr then
              lib.replaceStrings [ upload ] [ (uploadStage + upload) ] buildJob
            else
              lib.head (lib.splitString upload buildJob) + uploadStage
          )
        + lib.optionalString npm npmJobs
        + lib.optionalString vcr vcrJob;
      script = indent 10 (builtins.readFile ../../../packages/github/src/npm-stage.ts);
    in
    assert lib.assertMsg (
      lib.length parts == 2 && lib.length publishers == 2 && lib.hasInfix upload buildJob
    ) "Build template jobs changed";
    builtins.replaceStrings
      [
        "          @npmStageScript@\n"
        "@npmPackage@"
        "@vercelTeamId@"
        "@vercelTeamSlug@"
        "@vercelProject@"
        "@nodejs@"
        "@gnutar@"
        "@gzip@"
        "@gh@"
        "@coreutils@"
        "@diffutils@"
        "@skopeo@"
        "@curl@"
        "@jq@"
      ]
      [
        script
        (toString cfg.build.npm.package)
        (cfg.build.vcr.teamId or "")
        (cfg.build.vcr.teamSlug or "")
        (cfg.build.vcr.project or "")
        (pinned x86.nodejs_24)
        (pinned x86.gnutar)
        (pinned x86.gzip)
        (pinned x86.gh)
        (pinned x86.coreutils)
        (pinned x86.diffutils)
        (pinned x86.skopeo)
        (pinned x86.curl)
        (pinned x86.jq)
      ]
      generated;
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
    codeQuality.configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../../etc/github/workflows/github-code-quality.yaml;
      description = "Scheduled workflow for synchronizing open Standard findings to one issue.";
    };
    renovate.configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../../etc/github/workflows/renovate.yaml;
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
      default = builtins.toFile "check.yaml" (cacheJob (ordinaryWorkflow "check"));
      description = "Check workflow.";
    };
    test.configFile = lib.mkOption {
      type = lib.types.path;
      default = builtins.toFile "test.yaml" (cacheJob (ordinaryWorkflow "test"));
      description = "Test workflow.";
    };
    build = {
      npm.package = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        example = "@quantile-co/factory";
        description = "npm package Build stages: a release candidate tagged `<name>-v<version>`, then `npm stage publish` through trusted publishing for a package maintainer to approve with 2FA. The repository's github:build script packs it with `factory-github build --npm <directory>`.";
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
        description = "Vercel project Build pushes daemon images to, tagged with the main revision, through registry-only OIDC. The repository's github:build script builds them with `factory-github build --daemon <name>=<installable>`. An owner releases by pushing the revision to `production`.";
      };
      configFile = lib.mkOption {
        type = lib.types.path;
        default = builtins.toFile "build.yaml" (cacheJob buildWorkflow);
        description = "Build workflow: a build job without an OIDC token, then one publishing job per enabled target.";
      };
    };
  };
}
