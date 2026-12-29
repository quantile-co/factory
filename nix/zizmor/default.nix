{ lib, pkgs, ... }:
{
  options.quantile-co.factory.zizmor = {
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.zizmor;
      description = "zizmor: security audits for GitHub Actions workflows and actions.";
    };
    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/zizmor/zizmor.yaml;
      description = "zizmor configuration template.";
    };
  };
}
