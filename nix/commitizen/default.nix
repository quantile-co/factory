{ lib, pkgs, ... }:
{
  options.quantile-co.factory.commitizen = {
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.commitizen;
      description = "Commitizen CLI; factory check's commitizen check checks unpushed commits with it.";
    };
    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/commitizen/.cz.toml;
      description = "Native Commitizen configuration template.";
    };
  };
}
