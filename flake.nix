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
          # Build tests and packs one npm package on Namespace without registry
          # credentials. GitHub-hosted jobs then attach those bytes to a
          # release tagged at the dispatched commit and stage them on npm with
          # the job's OIDC identity: npm trusted publishing needs a
          # GitHub-hosted runner. A package maintainer approves on npm with 2FA.
          buildFile =
            let
              source = builtins.readFile factory.github.workflows.build.configFile;
              markers = [
                "  workflow_dispatch:\n"
                "    timeout-minutes: 30\n"
                "      - name: Build\n        env:\n"
              ];
            in
            assert lib.assertMsg (lib.all (
              marker: lib.length (lib.splitString marker source) == 2
            ) markers) "Factory expects one selected Build job";
            pkgs.writeText "build.yaml" (
              builtins.replaceStrings markers [
                (
                  "  workflow_dispatch:\n"
                  + "    inputs:\n"
                  + "      npm_package:\n"
                  + "        description: Package to stage on npm\n"
                  + "        type: choice\n"
                  + "        default: github\n"
                  + "        options:\n"
                  + "          - github\n"
                  + "          - namespace\n"
                )
                (
                  "    timeout-minutes: 30\n"
                  + "    outputs:\n"
                  + "      tag: \${{ steps.build.outputs.tag }}\n"
                  + "      file: \${{ steps.build.outputs.file }}\n"
                  + "      sha256: \${{ steps.build.outputs.sha256 }}\n"
                )
                (
                  "      - name: Build\n"
                  + "        id: build\n"
                  + "        env:\n"
                  + "          NPM_PACKAGE: \${{ inputs.npm_package }}\n"
                )
              ] source
              # Indented strings drop their common indent; jobs sit two deeper.
              + lib.concatMapStrings (line: lib.optionalString (line != "") "  ${line}" + "\n") (
                lib.splitString "\n" (
                  lib.removeSuffix "\n" ''

                        - name: Upload the tarball and its digest
                          uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
                          with:
                            name: npm
                            path: dist/npm/
                            if-no-files-found: error
                            retention-days: 7

                    release:
                      name: Release candidate
                      needs: build
                      runs-on: ubuntu-24.04
                      permissions:
                        checks: read
                        contents: write # Creates the tag and release; nothing else.
                      timeout-minutes: 10
                      steps:
                        - name: Require a signed commit that passed All
                          env:
                            GH_TOKEN: ''${{ github.token }}
                            GH_REPO: ''${{ github.repository }}
                          run: |
                            commit="repos/$GH_REPO/commits/$GITHUB_SHA"
                            [ "$(gh api "$commit" --jq .commit.verification.verified)" = true ]
                            [ "$(gh api "$commit/check-runs?check_name=All&status=completed" \
                              --jq '[.check_runs[] | select(.conclusion == "success")] | length')" -gt 0 ]

                        - name: Download the tarball and its digest
                          uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2
                          with:
                            name: npm
                            path: npm

                        - name: Attach them to a release tagged at this commit
                          working-directory: npm
                          env:
                            GH_TOKEN: ''${{ github.token }}
                            GH_REPO: ''${{ github.repository }}
                            TAG: ''${{ needs.build.outputs.tag }}
                            FILE: ''${{ needs.build.outputs.file }}
                            SHA256: ''${{ needs.build.outputs.sha256 }}
                          run: |
                            [ "$(ls)" = "$FILE"$'\n'"$FILE.sha256" ]
                            printf '%s  %s\n' "$SHA256" "$FILE" | cmp - "$FILE.sha256"
                            sha256sum --strict --check "$FILE.sha256"
                            # Fails if the tag exists: stage a new version instead.
                            gh release create "$TAG" "$FILE" "$FILE.sha256" \
                              --target "$GITHUB_SHA" --title "$TAG" --latest=false \
                              --notes "Staged on npm for a package maintainer to approve with 2FA."

                    stage:
                      name: Stage on npm
                      needs: [build, release]
                      runs-on: ubuntu-24.04
                      permissions:
                        contents: read
                        id-token: write # npm trusted publishing allows this workflow to stage only.
                      timeout-minutes: 10
                      steps:
                        - name: Check out repository
                          uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
                          with:
                            persist-credentials: false

                        - name: Set up Node
                          uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
                          with:
                            node-version: 24
                            package-manager-cache: false

                        - name: Stage the released tarball
                          env:
                            GH_TOKEN: ''${{ github.token }}
                            NPM_PACKAGE: ''${{ inputs.npm_package }}
                            SHA256: ''${{ needs.build.outputs.sha256 }}
                          run: node apps/github/stage.ts "$NPM_PACKAGE" "$SHA256"
                  ''
                )
              )
            );
        in
        {
          quantile-co.factory = {
            nixcache.publicKey = "quantile-co-nix-1:yta4fRrxneMltwNdE96I8yVACRYREZaP9qarCINA2HU=";

            github.workflows = {
              context = "public";
              turboCache = "namespace";
            };

            # Check squared also protects the factory app and this rule, the
            # configs downstream repositories copy, and the code their checks run.
            check-squared.protectedPaths = [
              "etc/**"
              "apps/web/**"
              "packages/shared/**"
              "packages/github/**"
              "packages/namespace/**"
              "packages/nix/**"
            ];

            # Public package outputs.
            flake.packages = {
              amp = agents.amp;
              hunk = agents.hunk;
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
              factory-github = factory.github.package;
              github-code-quality = factory.github.codeQuality.package;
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
              nodejs_24 = pkgs.nodejs_24;
              pnpm = pkgs.pnpm;
              python3 = pkgs.python3;
              uv = pkgs.uv;
              buf = pkgs.buf;
              sqlc = pkgs.sqlc;
              templ = pkgs.templ;
              container-structure-test = pkgs.container-structure-test;
              docker-client = pkgs.docker-client;
              skopeo = pkgs.skopeo;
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
                pkgs.nodejs_24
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
                agents.hunk
                pkgs.clickhouse
                factory.clickhousectl.package
                factory.langfuse.package
                factory.experiential.package
                factory.prek.package
                factory.prek.tools.package
                factory.prek.check.package
                factory.nixfmt.check.package
                factory.deadnix.check.package
                factory.statix.check.package
                factory.editorconfig.check.package
                factory.shellcheck.check.package
                factory.shfmt.check.package
                factory.markdownlint-cli2.check.package
                factory.actionlint.check.package
                factory.semgrep.test.package
                factory.semgrep.check.package
                factory.trivy.check.package
                factory.typos.check.package
                factory.vale.check.package
                factory.yamllint.check.package
                factory.taplo.check.package
                factory.taplo.format.package
                factory.nixfmt.fix.package
                factory.shfmt.fix.package
                factory.taplo.fix.package
                factory.editorconfig.fix.package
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
              ".amp/plugins/factory.js" = copy factory.amp.pluginFile;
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
                    types = [ "node" ];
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
              ".github/check-squared.json" = copy factory.check-squared.configFile;
              ".github/workflows/check.yaml" = copy factory.github.workflows.check.configFile;
              ".github/workflows/github-code-quality.yaml" = copy factory.github.workflows.codeQuality.configFile;
              ".github/workflows/test.yaml" = copy factory.github.workflows.test.configFile;
              ".github/workflows/build.yaml" = copy buildFile;
              ".github/renovate.json" = copy factory.renovate.configFile;
              ".github/workflows/renovate.yaml" = copy factory.github.workflows.renovate.configFile;
              ".semgrep/typescript" = copy (factory.semgrep.rulesDir + "/typescript");
              ".semgrep/tests/typescript" = copy (factory.semgrep.test.fixturesDir + "/typescript");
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
        check-squared = ./nix/check-squared;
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
        firebase = ./nix/firebase;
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
