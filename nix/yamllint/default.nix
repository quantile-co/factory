{ lib, pkgs, ... }:
{
  options.quantile-co.factory.yamllint = {
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.yamllint;
      description = "yamllint CLI.";
    };

    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/yamllint/.yamllint.yaml;
      description = "Native yamllint configuration template for consumer placement.";
    };
  };
}
