{ lib, ... }:
{
  options.quantile-co.factory.schemathesis = {
    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/schemathesis/schemathesis.toml;
      description = "Schemathesis configuration seed for the E2E run of a product's public API. Schemathesis itself comes with factory-python.";
    };
  };
}
