{ lib, ... }:
{
  options.quantile-co.factory.turbo = {
    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/turbo/turbo.json;
      description = "Native task-graph seed with opt-in remote build caching and uncached validation/fixes.";
    };
    shellHook = lib.mkOption {
      type = lib.types.lines;
      default = ''
        # Amp orbs read the Namespace cache with the token `factory amp nixcache`
        # writes; without one, Turbo stays local.
        if [[ ''${AMP_ORB:-} == 1 ]]; then
          export TURBO_CACHE="''${TURBO_CACHE:-local:rw,remote:r}"
        else
          export TURBO_CACHE="''${TURBO_CACHE:-local:rw}"
        fi
      '';
      description = "Opt-in Turbo cache default: local-only, plus remote reads in Amp orbs; preserve caller-selected CI cache access.";
    };
  };
}
