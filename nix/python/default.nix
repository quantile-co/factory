{ lib, ... }:
{
  options.quantile-co.factory.python.configFile = lib.mkOption {
    type = lib.types.path;
    default = ../../etc/python/pyproject.toml;
    description = "Root pyproject.toml seed: the uv workspace, the Import Linter contracts, Vulture, pytest and the horizontal list. `factory python rules` fills in its lists of package names.";
  };
}
