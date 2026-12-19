{ lib, pkgs, ... }:
{
  options.quantile-co.factory.vale = {
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.vale;
      description = "Vale CLI.";
    };

    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/vale/.vale.ini;
      description = "Native Vale configuration template for consumer placement.";
    };

    stylesDirectory = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/vale/styles;
      description = "Native Google and Quantile writing styles, including editable vocabulary files.";
    };
  };
}
