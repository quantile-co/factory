{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.quantile-co.factory.pnpm;
in
{
  options.quantile-co.factory.pnpm = {
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.pnpm;
      description = "Selected pnpm runtime; new manifest seeds use its version.";
    };
    packageJsonFile = lib.mkOption {
      type = lib.types.path;
      default = config.quantile-co.factory.oxfmt.formatFile "package.json" (
        pkgs.writeText "package.json" (
          # Preserve the native task order while pinning the selected runtime.
          builtins.replaceStrings
            [ "\"scripts\": {" ]
            [ "\"packageManager\": \"pnpm@${cfg.package.version}\",\n  \"scripts\": {" ]
            (builtins.readFile ../../etc/pnpm/package.json)
        )
      );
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
