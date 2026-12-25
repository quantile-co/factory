{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.quantile-co.factory.amp;
  nixcache = config.quantile-co.factory.nixcache;
in
{
  options.quantile-co.factory.amp = {
    setupFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/amp/setup;
      description = "Amp orb setup hook; copy to .agents/setup.";
    };
    resumeFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/amp/resume;
      description = "Amp orb resume hook; copy to .agents/resume.";
    };
    pluginFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/amp/plugin.ts;
      description = "Amp factory plugin entry that re-exports @quantile-co/factory-amp; copy to .amp/plugins/factory.ts and depend on @quantile-co/factory-amp.";
    };
    nixcache = {
      audience = lib.mkOption {
        type = lib.types.str;
        default = "namespace-nixcache";
        description = "Audience of the Amp workload-identity token that the Namespace trust relationship accepts.";
      };
      configFile = lib.mkOption {
        type = lib.types.package;
        readOnly = true;
        default = pkgs.writeText "factory-amp-nixcache.json" (
          builtins.toJSON {
            inherit (nixcache) tenant publicKey port;
            inherit (cfg.nixcache) audience;
          }
        );
        description = "The reader config `factory amp nixcache` reads.";
      };
      shellHook = lib.mkOption {
        type = lib.types.lines;
        readOnly = true;
        default = "export QUANTILE_FACTORY_AMP_NIXCACHE=${cfg.nixcache.configFile}";
        description = "Exports the reader config for `factory amp nixcache`.";
      };
    };
  };
}
