{ lib, pkgs, ... }:
{
  options.quantile-co.factory.shfmt = {
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.shfmt;
      description = "shfmt formatter; style is read from the consumer's .editorconfig.";
    };
  };
}
