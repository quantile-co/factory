{ lib, pkgs, ... }:
{
  options.quantile-co.factory.statix = {
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.statix;
      description = "Statix CLI.";
    };
  };
}
