{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.quantile-co.factory.check;
in
{
  # quantile.co, handbook and .github still read check-squared; drop these
  # aliases once their flakes use check.
  imports =
    map
      (
        name:
        lib.mkRenamedOptionModule
          [ "quantile-co" "factory" "check-squared" name ]
          [ "quantile-co" "factory" "check" name ]
      )
      [
        "protectedPaths"
        "configFile"
      ];

  options.quantile-co.factory.check = {
    protectedPaths = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ ];
      description = "Globs Check squared protects in this repository on top of its compiled-in floor; tests stay excluded. They take effect once on the default branch.";
    };
    configFile = lib.mkOption {
      type = lib.types.package;
      default = config.quantile-co.factory.oxfmt.formatFile "check.json" (
        pkgs.writeText "check.json" (builtins.toJSON { inherit (cfg) protectedPaths; })
      );
      description = "Check squared's per-repository protected paths; copy to .github/check.json.";
    };
  };
}
