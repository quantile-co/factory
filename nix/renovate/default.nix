{ lib, ... }:
{
  options.quantile-co.factory.renovate.configFile = lib.mkOption {
    type = lib.types.path;
    default = ../../etc/renovate/renovate.json;
    description = "Opt-in Renovate repository configuration; copy to .github/renovate.json to enable the org app.";
  };
}
