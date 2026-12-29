{
  description = "Quantile software factory";

  # Pinned upstream sources; exact revisions live in flake.lock.
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    llm-agents.url = "github:numtide/llm-agents.nix/main";
    semgrep-rules = {
      url = "github:semgrep/semgrep-rules/develop";
      flake = false;
    };
  };

  outputs =
    inputs:
    let
      lib = inputs.nixpkgs.lib;
      # Linux x64 only for now, the one platform Factory's binaries target.
      systems = [ "x86_64-linux" ];

      # This repository's selections, using the same modules exposed to consumers.
      project =
        { config, pkgs, ... }:
        let
          factory = config.quantile-co.factory;
          agents = inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system};
          copy = source: {
            inherit source;
            mode = "copy";
          };
          # Bun's release runtime for each target `bun build --compile` writes
          # a binary for, named as Bun names the target. nixpkgs pins three;
          # the other two are pinned here at the same version, so a Bun
          # update needs their hashes updated.
          bunRelease =
            name: hash:
            pkgs.fetchurl {
              url = "https://github.com/oven-sh/bun/releases/download/bun-v${pkgs.bun.version}/${name}.zip";
              inherit hash;
            };
          bunRuntimes =
            pkgs.runCommand "bun-runtimes-${pkgs.bun.version}" { nativeBuildInputs = [ pkgs.unzip ]; }
              ''
                mkdir $out
                unzip -p ${pkgs.bun.passthru.sources.x86_64-linux} '*/bun' > $out/linux-x64
                unzip -p ${pkgs.bun.passthru.sources.aarch64-linux} '*/bun' > $out/linux-arm64
                unzip -p ${pkgs.bun.passthru.sources.aarch64-darwin} '*/bun' > $out/darwin-arm64
                unzip -p ${bunRelease "bun-darwin-x64-baseline" "sha256-1KFVrfv9CRVes7oFyeOlRPOSl9emhhbTx3WfZ6tcR9w="} '*/bun' > $out/darwin-x64
                unzip -p ${bunRelease "bun-windows-x64-baseline" "sha256-DyDOZnTU8tvMjF1Z/fmfe6RfjDs2fg9Xgcv6MKHHjZk="} '*/bun.exe' > $out/windows-x64
                chmod +x $out/*
              '';
        in
        {
          quantile-co.factory = {
            # The root's test configs are the ones that run; their seeds are
            # the same text, so Qlty would report each as written twice.
            qlty.exclude = [ "etc/vitest/**" ];
            github.workflows = {
              # Every package is published at one version: each domain, the
              # apps that ship, and the factory command's binary for each kind
              # of computer.
              build.npm.packages =
                lib.genAttrs' [
                  "artifacts"
                  "audit"
                  "brand"
                  "build"
                  "caches"
                  "check"
                  "config"
                  "files"
                  "github"
                  "memory"
                  "renovate"
                  "runner"
                  "telemetry"
                  "test"
                  "utils"
                ] (name: lib.nameValuePair "@quantile-co/factory-${name}" "packages/ts/${name}")
                //
                  lib.genAttrs'
                    [
                      "darwin-arm64"
                      "darwin-x64"
                      "linux-arm64"
                      "linux-x64"
                      "windows-x64"
                    ]
                    (
                      platform:
                      lib.nameValuePair "@quantile-co/factory-cli-${platform}" "apps/ts/cli/platforms/${platform}"
                    )
                // {
                  "@quantile-co/factory-cli" = "apps/ts/cli";
                  "@quantile-co/factory-worker" = "apps/ts/worker";
                  "@quantile-co/factory-amp" = "apps/ts/amp";
                };
              build.ghcr.factory-web = ".#web-image";
            };

            # Public package outputs.
            flake.packages = {
              amp = agents.amp;
              bash = pkgs.bash;
              coreutils = pkgs.coreutils;
              diffutils = pkgs.diffutils;
              curl = pkgs.curl;
              ffmpeg = pkgs.ffmpeg;
              yt-dlp = pkgs.yt-dlp;
              marimo = pkgs.marimo;
              google-lighthouse = pkgs.google-lighthouse;
              xdg-utils = pkgs.xdg-utils;
              libsecret = pkgs.libsecret;
              direnv = pkgs.direnv;
              git = pkgs.git;
              jq = pkgs.jq;
              nix = pkgs.nix;
              namespace-cli = pkgs.namespace-cli;
              renovate = factory.renovate.package;
              commitizen = factory.commitizen.package;
              codecharta = factory.codecharta.package;
              qlty = factory.qlty.package;
              nixcache = factory.nixcache.package;
              shfmt = pkgs.shfmt;
              age = pkgs.age;
              gh = pkgs.gh;
              lnav = pkgs.lnav;
              bear = pkgs.bear;
              cmake = pkgs.cmake;
              meson = pkgs.meson;
              ninja = pkgs.ninja;
              pkg-config = pkgs.pkg-config;
              delve = pkgs.delve;
              gdb = pkgs.gdb;
              valgrind = pkgs.valgrind;
              go = pkgs.go;
              gopls = pkgs.gopls;
              gotools = pkgs.gotools;
              go-mockery = pkgs.go-mockery;
              nodejs_26 = pkgs.nodejs_26;
              pnpm = pkgs.pnpm;
              python3 = pkgs.python3;
              uv = pkgs.uv;
              buf = pkgs.buf;
              sqlc = pkgs.sqlc;
              templ = pkgs.templ;
              container-structure-test = pkgs.container-structure-test;
              docker-client = pkgs.docker-client;
              skopeo = pkgs.skopeo;
              web-image = factory.web.image;
              ngrok = pkgs.ngrok;
              nssTools = pkgs.nssTools;
              stripe-cli = pkgs.stripe-cli;
              duckdb = pkgs.duckdb;
              postgresql = pkgs.postgresql;
              clickhouse = pkgs.clickhouse;
              clickhousectl = factory.clickhousectl.package;
              langfuse = factory.langfuse.package;
              experiential = factory.experiential.package;
            };

            # Development tools and ordered shell initialization.
            flake.devShell = {
              shellHook = lib.concatStringsSep "\n" [
                factory.files.shellHook
                factory.amp.nixcache.shellHook
                factory.uv.shellHook
                factory.turbo.shellHook
                # Worker and the factory command compile with the pinned Bun's
                # unpatched release runtimes, one for each kind of computer.
                # The Linux ones load the system's /lib64 loader, so the
                # binaries run on any glibc Linux, not only on Nix.
                "export QUANTILE_FACTORY_BUN_RUNTIMES=${bunRuntimes}"
              ];
              packages = [
                pkgs.bash
                pkgs.coreutils
                pkgs.gnutar
                pkgs.gzip
                pkgs.diffutils
                pkgs.direnv
                pkgs.git
                pkgs.git-lfs
                pkgs.jq
                pkgs.nix
                pkgs.namespace-cli
                factory.nixcache.package
                pkgs.nodejs_26
                pkgs.bun
                pkgs.pnpm
                # Factory's own Python packages, and the small workspace the
                # Python seeds are tested on.
                pkgs.uv
                factory.ruff.package
                factory.mypy.package
                pkgs.gh
                pkgs.gitleaks
                pkgs.actionlint
                factory.zizmor.package
                pkgs.semgrep
                pkgs.shellcheck
                pkgs.shfmt
                pkgs.taplo
                pkgs.trivy
                pkgs.typos
                pkgs.vale
                pkgs.yamllint
                agents.amp
                pkgs.clickhouse
                factory.clickhousectl.package
                factory.langfuse.package
                factory.experiential.package
                factory.commitizen.package
                pkgs.nixfmt
                pkgs.deadnix
                pkgs.statix
                factory.qlty.package
                factory.codecharta.package
                factory.editorconfig.checker.package
                factory.markdownlint-cli2.package
              ]
              # `factory test --mutation` runs every kind but unit in a
              # Bubblewrap sandbox, which only Linux has.
              ++ lib.optional pkgs.stdenv.hostPlatform.isLinux pkgs.bubblewrap;
            };

            # Native configuration: managed copies and repository-owned seeds.
            files.entries = {
              # Factory's own opens with its map and its own rules; from
              # "Commands" on it is the seed, which nix/agents tests.
              "AGENTS.md" = {
                source = factory.agents.configFile;
                mode = "seed";
              };
              "README.md" = {
                source = factory.readme.withProject {
                  name = "Quantile factory";
                  description = "Quantile software factory";
                };
                mode = "seed";
              };
              "package.json" = {
                source = factory.pnpm.packageJsonFile;
                mode = "seed";
              };
              "pnpm-workspace.yaml" = {
                source = factory.pnpm.workspaceFile;
                mode = "seed";
              };
              "turbo.json" = {
                source = factory.turbo.configFile;
                mode = "seed";
              };
              "factory.json" = {
                source = factory.flake.factoryJsonFile;
                mode = "seed";
              };
              "LICENSE" = copy factory.license.mitFile;
              ".gitignore" = copy factory.git.ignoreFile;
              ".envrc" = copy factory.direnv.configFile;
              ".agents/setup" = copy factory.amp.setupFile;
              ".agents/resume" = copy factory.amp.resumeFile;
              ".amp/plugins/factory.ts" = copy factory.amp.pluginFile;
              ".husky/pre-push" = copy factory.husky.prePushFile;
              ".editorconfig" = copy factory.editorconfig.configFile;
              ".editorconfig-checker.json" = copy factory.editorconfig.checker.configFile;
              ".markdownlint-cli2.jsonc" = copy factory.markdownlint-cli2.configFile;
              ".gitleaks.toml" = copy factory.gitleaks.configFile;
              # Factory's own version files and release subject differ from the seed's.
              ".cz.toml" = {
                source = factory.commitizen.configFile;
                mode = "seed";
              };
              ".shellcheckrc" = copy factory.shellcheck.configFile;
              "statix.toml" = copy factory.statix.configFile;
              ".qlty/qlty.toml" = copy factory.qlty.configFile;
              ".qlty/.gitignore" = copy factory.qlty.ignoreFile;
              "taplo.toml" = copy factory.taplo.configFile;
              "trivy.yaml" = copy factory.trivy.configFile;
              "typos.toml" = copy factory.typos.configFile;
              ".vale.ini" = copy factory.vale.configFile;
              ".vale" = copy factory.vale.stylesDirectory;
              ".yamllint.yaml" = copy factory.yamllint.configFile;
              ".oxlintrc.json" = copy factory.oxlint.configFile;
              ".oxlint/plugin.ts" = copy factory.oxlint.pluginFile;
              ".oxfmtrc.json" = copy factory.oxfmt.configFile;
              "tsconfig.base.json" = copy factory.typescript.configFile;
              "tsconfig.build.json" = copy factory.typescript.buildConfigFile;
              # factory build config writes the aliases into it.
              "tsconfig.paths.json" = {
                source = factory.typescript.pathsFile;
                mode = "seed";
              };
              # The root project: the tests of the Nix modules and the
              # configuration written in TypeScript. Each app and package
              # checks its own source.
              "tsconfig.json" = copy (
                factory.typescript.withOverrides {
                  compilerOptions.types = [ "node" ];
                  include = [
                    "*.ts"
                    ".dependency-cruiser.ts"
                    ".amp/plugins/*.ts"
                    ".oxlint/*.ts"
                    "nix/**/*.test.ts"
                    "etc/**/*.ts"
                  ];
                  exclude = [
                    "**/dist/**"
                    "**/node_modules/**"
                  ];
                }
              );
              ".pnpmfile.mjs" = copy factory.pnpm.pnpmfile;
              ".dependency-cruiser.ts" = {
                source = factory.dependency-cruiser.configFile;
                mode = "seed";
              };
              "knip.json" = {
                source = factory.knip.configFile;
                mode = "seed";
              };
              "vitest.config.ts" = {
                source = factory.vitest.configFile;
                mode = "seed";
              };
              "vitest.integration.config.ts" = {
                source = factory.vitest.integrationConfigFile;
                mode = "seed";
              };
              "vitest.system.config.ts" = {
                source = factory.vitest.systemConfigFile;
                mode = "seed";
              };
              "vitest.all.config.ts" = {
                source = factory.vitest.allConfigFile;
                mode = "seed";
              };
              # Where a gate's target is not met yet, Factory's own file
              # holds today's number, so these differ from the seeds.
              "stryker.config.json" = {
                source = factory.stryker.configFile;
                mode = "seed";
              };
              "stryker.integration.config.json" = {
                source = factory.stryker.integrationConfigFile;
                mode = "seed";
              };
              "stryker.system.config.json" = {
                source = factory.stryker.systemConfigFile;
                mode = "seed";
              };
              "stryker.all.config.json" = {
                source = factory.stryker.allConfigFile;
                mode = "seed";
              };
              # The Python half. factory build config writes its lists of
              # package names into the first two, so they are seeds.
              "pyproject.toml" = {
                source = factory.python.configFile;
                mode = "seed";
              };
              "ruff.toml" = {
                source = factory.ruff.configFile;
                mode = "seed";
              };
              "mypy.ini" = copy factory.mypy.configFile;
              "pylint.toml" = copy factory.pylint.configFile;
              "conftest.py" = copy factory.python.conftestFile;
              ".dlcignore" = copy factory.codecharta.ignoreFile;
              ".github/actionlint.yaml" = copy factory.actionlint.configFile;
              ".github/zizmor.yaml" = copy factory.zizmor.configFile;
              ".github/workflows/check.yaml" = copy factory.github.workflows.check.configFile;
              ".github/workflows/audit.yaml" = copy factory.github.workflows.audit.configFile;
              ".github/workflows/test.yaml" = copy factory.github.workflows.test.configFile;
              ".github/workflows/build.yaml" = copy factory.github.workflows.build.configFile;
              ".github/renovate.json" = copy factory.renovate.configFile;
              ".github/workflows/renovate.yaml" = copy factory.github.workflows.renovate.configFile;
              ".semgrep/typescript" = copy (factory.semgrep.rulesDir + "/typescript");
              ".semgrep/tests/typescript" = copy (factory.semgrep.test.fixturesDir + "/typescript");
              ".semgrep/github" = copy (factory.semgrep.rulesDir + "/github");
              ".semgrep/tests/github" = copy (factory.semgrep.test.fixturesDir + "/github");
              ".semgrep/packs/typescript.yaml" = copy factory.semgrep.packs.typescript;
              ".semgrep/packs/github-actions.yaml" = copy factory.semgrep.packs.github-actions;
              ".semgrepignore" = copy factory.semgrep.ignoreFile;
            };
          };
        };

      # Evaluate the module configuration once for each supported system.
      configurations = lib.genAttrs systems (
        system:
        (lib.evalModules {
          specialArgs = {
            pkgs = import inputs.nixpkgs {
              inherit system;
              config.allowUnfree = true;
            };
            factoryInputs = inputs;
          };
          modules = [
            ./nix
            project
          ];
        }).config.quantile-co.factory.flake.outputs
      );
    in
    {
      # Native module entry points for consumers.
      nixModules = {
        default = ./nix;
        agents = ./nix/agents;
        amp = ./nix/amp;
        actionlint = ./nix/actionlint;
        clang-format = ./nix/clang-format;
        clang-tidy = ./nix/clang-tidy;
        cli = ./nix/cli;
        clickhousectl = ./nix/clickhousectl;
        codecharta = ./nix/codecharta;
        commitizen = ./nix/commitizen;
        dependency-cruiser = ./nix/dependency-cruiser;
        direnv = ./nix/direnv;
        editorconfig = ./nix/editorconfig;
        emscripten = ./nix/emscripten;
        flake = ./nix/flake;
        git = ./nix/git;
        github = ./nix/github;
        gitleaks = ./nix/gitleaks;
        golangci-lint = ./nix/golangci-lint;
        husky = ./nix/husky;
        knip = ./nix/knip;
        langfuse = ./nix/langfuse;
        license = ./nix/license;
        markdownlint-cli2 = ./nix/markdownlint-cli2;
        mypy = ./nix/mypy;
        nixcache = ./nix/nixcache;
        oxfmt = ./nix/oxfmt;
        oxlint = ./nix/oxlint;
        playwright = ./nix/playwright;
        pnpm = ./nix/pnpm;
        prettier = ./nix/prettier;
        protoc = ./nix/protoc;
        pylint = ./nix/pylint;
        python = ./nix/python;
        qlty = ./nix/qlty;
        readme = ./nix/readme;
        renovate = ./nix/renovate;
        resend-cli = ./nix/resend-cli;
        ruff = ./nix/ruff;
        schemathesis = ./nix/schemathesis;
        semgrep = ./nix/semgrep;
        shellcheck = ./nix/shellcheck;
        statix = ./nix/statix;
        stryker = ./nix/stryker;
        taplo = ./nix/taplo;
        trivy = ./nix/trivy;
        turbo = ./nix/turbo;
        typescript = ./nix/typescript;
        typos = ./nix/typos;
        uv = ./nix/uv;
        vale = ./nix/vale;
        vitest = ./nix/vitest;
        web = ./nix/web;
        yamllint = ./nix/yamllint;
        zizmor = ./nix/zizmor;
      };

      templates.default = {
        path = ./etc/flake;
        description = "Minimal Factory-backed pnpm/Turbo workspace.";
        welcomeText = ''
          Initialize Git if needed, then stage flake.nix before evaluating it.
          Run nix develop to create the native configuration seeds.
          Review and stage those files, approve .envrc with direnv allow,
          then run pnpm install to generate this repository's own lockfile.
          Add real app/package tasks before treating an empty task graph as validation.
        '';
      };

      # Project the evaluated per-system outputs into the flake interface.
      packages = builtins.mapAttrs (_: configuration: configuration.packages) configurations;
      devShells = builtins.mapAttrs (_: configuration: configuration.devShells) configurations;
    };
}
