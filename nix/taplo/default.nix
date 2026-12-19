{ lib, pkgs, ... }:
{
  options.quantile-co.factory.taplo = {
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.taplo;
      description = "Taplo CLI.";
    };

    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/taplo/taplo.toml;
      description = "Optional native Taplo configuration template for consumer placement.";
    };
  };
}
