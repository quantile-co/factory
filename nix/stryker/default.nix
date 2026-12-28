{ lib, ... }:
{
  options.quantile-co.factory.stryker = {
    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/stryker/stryker.config.json;
      description = "Stryker configuration seed for the mutation run of types, services and utils with the unit tests.";
    };
    integrationConfigFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/stryker/stryker.integration.config.json;
      description = "Stryker configuration seed for the mutation run of adapters with the integration tests.";
    };
    systemConfigFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/stryker/stryker.system.config.json;
      description = "Stryker configuration seed for the mutation run of entry points with the system tests.";
    };
    allConfigFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/stryker/stryker.all.config.json;
      description = "Stryker configuration seed for the mutation run of all the code with every test.";
    };
  };
}
