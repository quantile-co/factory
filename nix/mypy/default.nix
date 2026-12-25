{ lib, pkgs, ... }:
{
  options.quantile-co.factory.mypy = {
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.mypy;
      description = "mypy CLI.";
    };
    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/mypy/mypy.ini;
      description = "mypy configuration template.";
    };
  };
}
