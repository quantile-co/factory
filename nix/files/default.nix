{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.quantile-co.factory.files;
  # Each entry becomes a NAME MODE SOURCE triple on files.sh's command line.
  arguments = lib.concatMapStringsSep " " (
    name:
    lib.escapeShellArgs [
      name
      cfg.entries.${name}.mode
      "${cfg.entries.${name}.source}"
    ]
  ) (builtins.attrNames cfg.entries);
in
{
  options.quantile-co.factory.files = {
    entries = lib.mkOption {
      type = lib.types.attrsOf (
        lib.types.submodule {
          options = {
            source = lib.mkOption {
              type = lib.types.path;
              description = "Store-backed file or directory source.";
            };
            mode = lib.mkOption {
              type = lib.types.enum [
                "copy"
                "seed"
              ];
              description = "Exact copy or repository-owned seed.";
            };
          };
        }
      );
      default = { };
      description = "Explicit native destinations, sources and ownership modes.";
    };
    manifestFile = lib.mkOption {
      type = lib.types.package;
      readOnly = true;
      default = pkgs.writeText "factory-files.json" (
        builtins.toJSON (
          lib.mapAttrsToList (name: entry: {
            inherit name;
            inherit (entry) mode;
            source = "${entry.source}";
          }) cfg.entries
        )
      );
      description = "The entries as the manifest `factory files` and factory check's files check read.";
    };
    shellHook = lib.mkOption {
      type = lib.types.lines;
      default = ''
        export QUANTILE_FACTORY_FILES=${cfg.manifestFile}
        (
          root="$(${lib.getExe pkgs.git} rev-parse --show-toplevel)" || exit
          cd "$root" || exit
          ${lib.getExe cfg.package} write
        ) || return
      '';
      description = "Opt-in managed-file reconciliation from the runtime checkout root.";
    };
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.writeShellApplication {
        name = "factory-files";
        runtimeInputs = [
          pkgs.coreutils
          pkgs.diffutils
          pkgs.findutils
          pkgs.git
        ];
        text = ''
          [[ $# -eq 1 ]] || { echo "Usage: factory-files write|check" >&2; exit 1; }
          exec ${pkgs.bash}/bin/bash ${./files.sh} "$1" ${arguments}
        '';
      };
      description = "Self-contained managed-file CLI; bootstrap does not require node_modules.";
    };
  };
}
