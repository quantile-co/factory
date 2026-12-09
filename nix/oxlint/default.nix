{ lib, ... }:
{
  options.quantile-co.factory.oxlint = {
    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/oxlint/default.json;
      description = "Oxlint configuration template; callers select the CLI.";
    };
    pluginFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/oxlint/plugin.ts;
      description = "Oxlint plugin with the Effective TypeScript rules.";
    };
  };
}
