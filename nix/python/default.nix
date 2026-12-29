{ lib, ... }:
{
  options.quantile-co.factory.python = {
    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/python/pyproject.toml;
      description = "Root pyproject.toml seed: the uv workspace, the factory-python dev dependency, the test gates, the Import Linter contracts, Vulture, pytest and the horizontal list. `factory build config` fills in its lists of package names.";
    };
    conftestFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/python/conftest.py;
      description = "Root conftest.py: gives each test the marker of the folder it is in, so `factory test` can run one kind.";
    };
  };
}
