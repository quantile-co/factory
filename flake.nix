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
    # Workflow steps run Worker, apps/worker, from this earlier revision of
    # Factory, the way downstream repositories run the revision they pin.
    factory = {
      url = "github:quantile-co/factory/c18bd15d37e121ee11bd54c1a555cd416c1ad049";
      flake = false;
    };
  };

  outputs =
    inputs:
    let
      lib = inputs.nixpkgs.lib;
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "aarch64-darwin"
      ];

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
        in
        {
          quantile-co.factory = {
            nixcache = {
              publicKey = "quantile-co-cache-1:BTf3y3kWIqF9UNZxQa4DeLAnYLHqnHDKhTPPeKbo8bg=";
              # The Vault object holding the matching key, which only main's Sign job
              # may reveal; it signs Turbo artifacts.
              signingSecret = "sec_nbsm8f42nk";
            };

            github.workflows = {
              source = inputs.factory;
              build.npm.packages = {
                "@quantile-co/factory-shared" = "packages/shared";
                "@quantile-co/factory-cli" = "apps/cli";
                "@quantile-co/factory-worker" = "apps/worker";
                "@quantile-co/factory-amp" = "apps/amp";
              };
              build.ghcr.factory-web = ".#web-image";
            };

            # Check squared also protects the factory app and this rule, the
            # configs downstream repositories copy, and the code their checks run.
            check.protectedPaths = [
              "etc/**"
              "apps/amp/**"
              "apps/cli/**"
              "apps/web/**"
              "apps/worker/**"
              "packages/shared/**"
            ];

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
              # The CLI's Nixpkgs metadata omits its Chromium platform restriction.
              google-lighthouse = pkgs.google-lighthouse.overrideAttrs (previous: {
                meta = previous.meta // {
                  inherit (pkgs.chromium.meta) platforms;
                };
              });
              xdg-utils = pkgs.xdg-utils;
              libsecret = pkgs.libsecret;
              direnv = pkgs.direnv;
              git = pkgs.git;
              jq = pkgs.jq;
              nix = pkgs.nix;
              namespace-cli = pkgs.namespace-cli;
              renovate = factory.renovate.package;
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
              k9s = pkgs.k9s;
              kubernetes-helm = pkgs.kubernetes-helm;
              kustomize = pkgs.kustomize;
              minikube = pkgs.minikube;
              tilt = pkgs.tilt;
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
                factory.uv.shellHook
                factory.turbo.shellHook
                # Worker compiles with the pinned Bun's unpatched release
                # runtime, which loads the system's /lib64 loader, so the
                # binary runs on any glibc Linux, not only on Nix.
                "export QUANTILE_FACTORY_BUN_RUNTIME=${
                  pkgs.runCommand "bun-runtime" { nativeBuildInputs = [ pkgs.unzip ]; } ''
                    unzip -j ${pkgs.bun.src} '*/bun' -d $out
                  ''
                }/bun"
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
                factory.amp.nixcache.package
                pkgs.nodejs_26
                pkgs.bun
                pkgs.pnpm
                pkgs.gh
                pkgs.gitleaks
                pkgs.actionlint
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
                factory.prek.package
                factory.prek.tools.package
                factory.nixfmt.package
                factory.deadnix.package
                factory.statix.package
                factory.editorconfig.checker.package
                factory.markdownlint-cli2.package
              ];
            };

            # Native configuration: managed copies and repository-owned seeds.
            files.entries = {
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
              ".pre-commit-config.yaml" = copy factory.prek.configFile;
              ".gitleaks.toml" = copy factory.gitleaks.configFile;
              ".cz.toml" = copy factory.commitizen.configFile;
              ".shellcheckrc" = copy factory.shellcheck.configFile;
              "statix.toml" = copy (
                pkgs.writeText "statix.toml" ''
                  # Prefer explicit, qualified package assignments in this repository.
                  disabled = ["manual_inherit_from"]
                ''
              );
              "taplo.toml" = copy factory.taplo.configFile;
              "trivy.yaml" = copy factory.trivy.configFile;
              "typos.toml" = copy factory.typos.configFile;
              ".vale.ini" = copy factory.vale.configFile;
              ".vale" = copy factory.vale.stylesDirectory;
              ".yamllint.yaml" = copy factory.yamllint.configFile;
              ".oxlintrc.json" = copy factory.oxlint.configFile;
              ".oxlint/plugin.ts" = copy factory.oxlint.pluginFile;
              ".oxfmtrc.json" = copy factory.oxfmt.configFile;
              "tsconfig.json" = copy (
                factory.typescript.withOverrides {
                  compilerOptions = {
                    module = "ESNext";
                    moduleResolution = "Bundler";
                    allowImportingTsExtensions = true;
                    resolveJsonModule = true;
                    types = [ "node" ];
                    # The Bun apps bundle Shared's source; each app's own
                    # tsconfig repeats this map, since Bun reads only that one.
                    paths."#shared/*" = [ "./packages/shared/src/*" ];
                  };
                  include = [
                    "*.test.ts"
                    "nix/**/*.test.ts"
                    "apps/**/*.ts"
                    "packages/**/*.ts"
                    "etc/oxlint/*.ts"
                    "etc/pnpm/**/*.ts"
                  ];
                  exclude = [
                    "**/dist/**"
                    "**/node_modules/**"
                    # The factory web app is a Next.js project with its own tsconfig.
                    "apps/web/**"
                  ];
                }
              );
              ".github/actionlint.yaml" = copy factory.actionlint.configFile;
              ".github/check.json" = copy factory.check.configFile;
              # The released factory app still reads the old name; drop this
              # once its production release reads check.json.
              ".github/check-squared.json" = copy factory.check.configFile;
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
        amp = ./nix/amp;
        brand = ./nix/brand;
        check = ./nix/check;
        actionlint = ./nix/actionlint;
        clang-format = ./nix/clang-format;
        clang-tidy = ./nix/clang-tidy;
        clickhousectl = ./nix/clickhousectl;
        commitizen = ./nix/commitizen;
        conftest = ./nix/conftest;
        deadnix = ./nix/deadnix;
        direnv = ./nix/direnv;
        editorconfig = ./nix/editorconfig;
        emscripten = ./nix/emscripten;
        files = ./nix/files;
        flake = ./nix/flake;
        git = ./nix/git;
        github = ./nix/github;
        gitleaks = ./nix/gitleaks;
        gofumpt = ./nix/gofumpt;
        goimports = ./nix/goimports;
        golangci-lint = ./nix/golangci-lint;
        husky = ./nix/husky;
        keep-sorted = ./nix/keep-sorted;
        knip = ./nix/knip;
        kubeconform = ./nix/kubeconform;
        kubectl = ./nix/kubectl;
        langfuse = ./nix/langfuse;
        license = ./nix/license;
        markdownlint-cli2 = ./nix/markdownlint-cli2;
        mypy = ./nix/mypy;
        nixcache = ./nix/nixcache;
        nixfmt = ./nix/nixfmt;
        opa = ./nix/opa;
        oxfmt = ./nix/oxfmt;
        oxlint = ./nix/oxlint;
        playwright = ./nix/playwright;
        pnpm = ./nix/pnpm;
        prek = ./nix/prek;
        prettier = ./nix/prettier;
        protoc = ./nix/protoc;
        pylint = ./nix/pylint;
        readme = ./nix/readme;
        renovate = ./nix/renovate;
        resend-cli = ./nix/resend-cli;
        ruff = ./nix/ruff;
        semgrep = ./nix/semgrep;
        shellcheck = ./nix/shellcheck;
        shfmt = ./nix/shfmt;
        statix = ./nix/statix;
        taplo = ./nix/taplo;
        trivy = ./nix/trivy;
        turbo = ./nix/turbo;
        typescript = ./nix/typescript;
        typos = ./nix/typos;
        uv = ./nix/uv;
        vale = ./nix/vale;
        wabt = ./nix/wabt;
        wasm-tools = ./nix/wasm-tools;
        web = ./nix/web;
        yamllint = ./nix/yamllint;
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
