{ lib, ... }:
{
  options.quantile-co.factory.vitest = {
    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/vitest/vitest.config.ts;
      description = "Vitest configuration seed for the unit tests: every *.test.ts next to the code it tests, with the coverage gate on types, services and utils.";
    };
    integrationConfigFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/vitest/vitest.integration.config.ts;
      description = "Vitest configuration seed for *.integration.test.ts: one adapter against the real thing it talks to, with the coverage gate on adapters.";
    };
    systemConfigFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/vitest/vitest.system.config.ts;
      description = "Vitest configuration seed for *.system.test.ts: an entry point with everything behind it real, with the coverage gate on entry points.";
    };
    allConfigFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/vitest/vitest.all.config.ts;
      description = "Vitest configuration seed for every test in one run, which measures what any of them reaches.";
    };
    e2eConfigFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/vitest/vitest.e2e.config.ts;
      description = "Vitest configuration seed for the two E2E runs Vitest starts against the built product: Bombadil's walk of the UI and Schemathesis's run of the public API. A repository with a product to drive adds it.";
    };
  };
}
