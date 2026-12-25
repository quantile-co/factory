{ lib, pkgs, ... }:
{
  options.quantile-co.factory.ruff = {
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.ruff;
      description = "Ruff formatter and linter CLI.";
    };
    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/ruff/ruff.toml;
      description = "Ruff configuration template.";
    };
  };
}
