{ lib, pkgs, ... }:
{
  options.quantile-co.factory.typos = {
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.typos;
      description = "typos CLI.";
    };

    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/typos/typos.toml;
      description = "Optional native typos configuration template for consumer placement.";
    };
  };
}
