{
  config,
  lib,
  pkgs,
  ...
}:
{
  options.quantile-co.factory.pnpm = {
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.pnpm;
      description = "Selected pnpm runtime, which switches to the version a repository's package.json pins.";
    };
    packageJsonFile = lib.mkOption {
      type = lib.types.path;
      # The seed pins the pnpm version Factory itself runs: the workspace seed's
      # permissions setting needs pnpm 12.18 or later.
      default = config.quantile-co.factory.oxfmt.formatFile "package.json" ../../etc/pnpm/package.json;
      description = "Native package.json seed; existing project scripts, dependencies and pins stay repository-owned.";
    };
    workspaceFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/pnpm/pnpm-workspace.yaml;
      description = "Native workspace and dependency-build-policy seed.";
    };
    pnpmfile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/pnpm/.pnpmfile.mjs;
      description = "pnpm hook file: when a package is packed, points its exports at dist instead of src.";
    };
  };
}
