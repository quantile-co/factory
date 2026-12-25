{ lib, pkgs, ... }:
{
  options.quantile-co.factory.golangci-lint = {
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.golangci-lint;
      description = "golangci-lint v2 executable.";
    };
    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/golangci-lint/.golangci.yml;
      description = "Native golangci-lint v2 configuration template.";
    };
  };
}
