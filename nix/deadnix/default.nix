{ lib, pkgs, ... }:
{
  options.quantile-co.factory.deadnix = {
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.deadnix;
      description = "deadnix CLI.";
    };
  };
}
