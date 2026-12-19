{ lib, pkgs, ... }:
{
  options.quantile-co.factory.markdownlint-cli2 = {
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.markdownlint-cli2;
      description = "markdownlint-cli2 CLI.";
    };
    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/markdownlint-cli2/.markdownlint-cli2.jsonc;
      description = "Markdownlint configuration template.";
    };
  };
}
