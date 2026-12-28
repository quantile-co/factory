{ lib, ... }:
{
  options.quantile-co.factory.vitest = {
    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/vitest/vitest.config.ts;
      description = "Vitest configuration seed: one run for every *.test.ts next to the code it tests.";
    };
    integrationConfigFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/vitest/vitest.integration.config.ts;
      description = "Vitest configuration seed for *.integration.test.ts, the tests that start a process or a server.";
    };
  };
}
