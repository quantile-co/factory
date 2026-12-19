{ lib, pkgs, ... }:
{
  options.quantile-co.factory.trivy = {
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.trivy;
      description = "Trivy CLI.";
    };

    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/trivy/trivy.yaml;
      description = "Optional native Trivy configuration template for consumer placement.";
    };
  };
}
