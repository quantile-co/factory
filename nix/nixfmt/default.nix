{ lib, pkgs, ... }:
{
  options.quantile-co.factory.nixfmt = {
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.nixfmt;
      description = "nixfmt CLI.";
    };
  };
}
