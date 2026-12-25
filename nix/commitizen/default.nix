{ lib, pkgs, ... }:
{
  options.quantile-co.factory.commitizen = {
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.commitizen;
      description = "Commitizen CLI; factory check checks unpushed commits with it when .cz.toml exists.";
    };
    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/commitizen/.cz.toml;
      description = "Native Commitizen configuration template.";
    };
  };
}
