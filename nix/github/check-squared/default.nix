{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.quantile-co.factory.github.checkSquared;
in
{
  options.quantile-co.factory.github.checkSquared = {
    protectedPaths = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ ];
      description = "Globs Check squared protects in this repository on top of its compiled-in floor; tests stay excluded. They take effect once on the default branch.";
    };
    configFile = lib.mkOption {
      type = lib.types.package;
      default = config.quantile-co.factory.oxfmt.formatFile "check-squared.json" (
        pkgs.writeText "check-squared.json" (builtins.toJSON { inherit (cfg) protectedPaths; })
      );
      description = "Check squared's per-repository protected paths; copy to .github/check-squared.json.";
    };
  };
}
