{ lib, pkgs, ... }:
{
  options.quantile-co.factory.prettier = {
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.prettier;
      description = "Prettier CLI.";
    };
    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/prettier/.prettierrc.json;
      description = "Prettier style template.";
    };
    ignoreFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/prettier/.prettierignore;
      description = "Prettier ignore template.";
    };
  };
}
