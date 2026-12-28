{ lib, ... }:
{
  options.quantile-co.factory.statix.configFile = lib.mkOption {
    type = lib.types.path;
    default = ../../etc/statix/statix.toml;
    description = "Statix configuration template.";
  };
}
