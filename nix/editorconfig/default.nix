{ lib, pkgs, ... }:
{
  options.quantile-co.factory.editorconfig = {
    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/editorconfig/.editorconfig;
      description = "EditorConfig configuration file.";
    };
    checker.configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/editorconfig/.editorconfig-checker.json;
      description = "EditorConfig Checker configuration template.";
    };
    checker.package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.editorconfig-checker;
      description = "EditorConfig Checker CLI.";
    };
  };
}
