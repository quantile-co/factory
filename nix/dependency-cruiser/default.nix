{ lib, ... }:
{
  options.quantile-co.factory.dependency-cruiser.configFile = lib.mkOption {
    type = lib.types.path;
    default = ../../etc/dependency-cruiser/.dependency-cruiser.ts;
    description = "Dependency Cruiser configuration seed: the tier and ring rules, with a horizontal list the repository fills in.";
  };
}
