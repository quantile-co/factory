{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.quantile-co.factory.ruff;
  target = "py${lib.replaceStrings [ "." ] [ "" ] pkgs.python3.pythonVersion}";
  selected =
    name: command:
    pkgs.writeShellApplication {
      inherit name;
      runtimeInputs = [
        cfg.package
        pkgs.git
        pkgs.coreutils
      ];
      text = ''
        cd "$(git rev-parse --show-toplevel)"
        paths=("$@")
        if (( ''${#paths[@]} == 0 )); then
          paths=( '*.py' '*.pyi' )
        fi
        scratch=$(mktemp -d)
        trap 'rm -rf -- "$scratch"' EXIT
        git ls-files --cached --others --exclude-standard -z -- "''${paths[@]}" > "$scratch/paths"
        files=()
        while IFS= read -r -d "" file; do
          if [ -f "$file" ] && [ ! -L "$file" ] &&
            [[ "$file" == *.py || "$file" == *.pyi ]]; then
            files+=("$file")
          fi
        done < "$scratch/paths"
        if (( ''${#files[@]} == 0 )); then exit 0; fi
        ${command}
      '';
    };
  ruffConfig = ''
    config="''${RUFF_CONFIG_FILE:-ruff.toml}"
    test -f "$config" || { echo "Missing native Ruff config: $config" >&2; exit 1; }
    target="''${RUFF_TARGET_VERSION:-${target}}"
  '';
in
{
  options.quantile-co.factory.ruff = {
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.ruff;
      description = "Ruff formatter and linter CLI.";
    };
    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/ruff/ruff.toml;
      description = "Ruff configuration template.";
    };
    check.package = lib.mkOption {
      type = lib.types.package;
      default = selected "check-python-ruff" ''
        ${ruffConfig}
        ruff check --no-cache --config "$config" --target-version "$target" -- "''${files[@]}"
      '';
      description = "Read-only Ruff lint on Git-selected regular Python source.";
    };
    format.check.package = lib.mkOption {
      type = lib.types.package;
      default = selected "check-python-format" ''
        ${ruffConfig}
        ruff format --check --config "$config" --target-version "$target" -- "''${files[@]}"
      '';
      description = "Read-only Ruff formatting check on Git-selected Python source.";
    };
  };
}
