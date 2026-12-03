{ lib, ... }:
{
  options.quantile-co.factory.oxlint = {
    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/oxlint/default.json;
      description = "Oxlint configuration for .oxlintrc.json.";
    };
    policyPluginFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/oxlint/policy.mjs;
      description = "Factory TypeScript policies for .oxlint/policy.mjs.";
    };
  };
}
