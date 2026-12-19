{ lib, pkgs, ... }:
{
  options.quantile-co.factory.actionlint = {
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.actionlint;
      description = "GitHub Actions linter.";
    };
    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/actionlint/actionlint.yaml;
      description = "Actionlint configuration template.";
    };
  };
}
