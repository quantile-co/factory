{
  description = "Project development environment";

  inputs = {
    factory.url = "github:quantile-co/factory";
    nixpkgs.follows = "factory/nixpkgs";
  };

  outputs =
    { factory, nixpkgs, ... }:
    let
      lib = nixpkgs.lib;
      # Linux x64 only for now, the one platform Factory's binaries target.
      systems = [ "x86_64-linux" ];
      project =
        { config, pkgs, ... }:
        let
          tools = config.quantile-co.factory;
          copy = source: {
            inherit source;
            mode = "copy";
          };
          seed = source: {
            inherit source;
            mode = "seed";
          };
        in
        {
          quantile-co.factory = {
            flake.packages = {
              direnv = pkgs.direnv;
              jq = pkgs.jq;
              nodejs_26 = pkgs.nodejs_26;
              pnpm = tools.pnpm.package;
              codecharta = tools.codecharta.package;
              qlty = tools.qlty.package;
            };
            flake.devShell = {
              shellHook = lib.concatStringsSep "\n" [
                tools.files.shellHook
                tools.turbo.shellHook
              ];
              packages = [
                pkgs.git
                pkgs.git-lfs
                pkgs.nix
                pkgs.direnv
                pkgs.jq
                pkgs.nodejs_26
                tools.pnpm.package
                tools.qlty.package
                tools.codecharta.package
              ]
              # `factory test --mutation` runs every kind but unit in a
              # Bubblewrap sandbox, which only Linux has.
              ++ lib.optional pkgs.stdenv.hostPlatform.isLinux pkgs.bubblewrap;
            };
            files.entries = {
              ".envrc" = copy tools.direnv.configFile;
              "AGENTS.md" = seed tools.agents.configFile;
              ".agents/setup" = copy tools.amp.setupFile;
              ".agents/resume" = copy tools.amp.resumeFile;
              ".amp/plugins/factory.ts" = copy tools.amp.pluginFile;
              ".gitignore" = seed tools.git.ignoreFile;
              ".husky/pre-push" = copy tools.husky.prePushFile;
              ".oxlintrc.json" = copy tools.oxlint.configFile;
              ".oxlint/plugin.ts" = copy tools.oxlint.pluginFile;
              ".oxfmtrc.json" = copy tools.oxfmt.configFile;
              "package.json" = seed tools.pnpm.packageJsonFile;
              "pnpm-workspace.yaml" = seed tools.pnpm.workspaceFile;
              "turbo.json" = seed tools.turbo.configFile;
              "factory.json" = seed tools.flake.factoryJsonFile;
              "tsconfig.base.json" = copy tools.typescript.configFile;
              "tsconfig.build.json" = copy tools.typescript.buildConfigFile;
              # factory build config writes the aliases into it.
              "tsconfig.paths.json" = seed tools.typescript.pathsFile;
              # The root project: the configuration written in TypeScript.
              # Each app and package checks its own source.
              "tsconfig.json" = seed (
                tools.typescript.withOverrides {
                  compilerOptions.types = [ "node" ];
                  include = [
                    "*.ts"
                    ".dependency-cruiser.ts"
                    ".amp/plugins/*.ts"
                    ".oxlint/*.ts"
                  ];
                }
              );
              ".pnpmfile.mjs" = copy tools.pnpm.pnpmfile;
              ".dependency-cruiser.ts" = seed tools.dependency-cruiser.configFile;
              "knip.json" = seed tools.knip.configFile;
              ".qlty/qlty.toml" = seed tools.qlty.configFile;
              ".qlty/.gitignore" = copy tools.qlty.ignoreFile;
              "vitest.config.ts" = seed tools.vitest.configFile;
              "vitest.integration.config.ts" = seed tools.vitest.integrationConfigFile;
              "vitest.system.config.ts" = seed tools.vitest.systemConfigFile;
              "vitest.all.config.ts" = seed tools.vitest.allConfigFile;
              "stryker.config.json" = seed tools.stryker.configFile;
              "stryker.integration.config.json" = seed tools.stryker.integrationConfigFile;
              "stryker.system.config.json" = seed tools.stryker.systemConfigFile;
              "stryker.all.config.json" = seed tools.stryker.allConfigFile;
              # A repository with Python adds pkgs.uv, tools.ruff.package and
              # pkgs.taplo to the packages above, tools.uv.shellHook to the
              # shell hook, and these files. factory build config writes its
              # lists of package names into the first two.
              #
              # "pyproject.toml" = seed tools.python.configFile;
              # "ruff.toml" = seed tools.ruff.configFile;
              # "mypy.ini" = copy tools.mypy.configFile;
              # "pylint.toml" = copy tools.pylint.configFile;
              # "conftest.py" = copy tools.python.conftestFile;
              #
              # A repository with a product to drive adds @playwright/test and
              # @antithesishq/bombadil to its dev dependencies, and
              # (tools.playwright.shellHookWithVersion "<the @playwright/test
              # version>") to the shell hook: Playwright and Bombadil then use
              # the Chrome for Testing that Factory pins, with no download.
              # `factory test e2e` runs the tools whose files are here.
              # Schemathesis comes with factory-python.
              #
              # "playwright.config.ts" = seed tools.playwright.configFile;
              # "vitest.e2e.config.ts" = seed tools.vitest.e2eConfigFile;
              # "schemathesis.toml" = seed tools.schemathesis.configFile;
              #
              # CodeCharta's word view leaves out the words in this file.
              #
              # ".dlcignore" = seed tools.codecharta.ignoreFile;
            };
          };
        };
      configurations = lib.genAttrs systems (
        system:
        (lib.evalModules {
          specialArgs = {
            pkgs = import nixpkgs {
              inherit system;
              # Qlty's license allows every use but reselling Qlty itself.
              config.allowUnfreePredicate = package: lib.getName package == "qlty";
            };
            factoryInputs = factory.inputs;
          };
          modules = [
            factory.nixModules.default
            project
          ];
        }).config.quantile-co.factory.flake.outputs
      );
    in
    {
      packages = builtins.mapAttrs (_: configuration: configuration.packages) configurations;
      devShells = builtins.mapAttrs (_: configuration: configuration.devShells) configurations;
    };
}
