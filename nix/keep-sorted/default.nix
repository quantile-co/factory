{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.quantile-co.factory.keep-sorted;
  hook = pkgs.writeShellApplication {
    name = "check-keep-sorted";
    runtimeInputs = [
      cfg.package
      config.quantile-co.factory.prek.package
      pkgs.git
      pkgs.yq-go
    ];
    text = ''
      cd "$(git rev-parse --show-toplevel)"
      config="''${PREK_CONFIG_FILE:-.pre-commit-config.yaml}"
      test -f "$config" || { echo "Missing native Prek config: $config" >&2; exit 1; }
      # Prek can report a skipped hook as success. Require the pre-push stage.
      if ! yq -e '.repos[].hooks[] | select(.id == "keep-sorted" and (.stages | contains(["pre-push"])))' "$config" > /dev/null; then
        echo 'Native Prek config must enable the keep-sorted hook at pre-push.' >&2
        exit 1
      fi
      prek --config "$config" run keep-sorted --all-files --stage pre-push
    '';
  };
in
{
  options.quantile-co.factory.keep-sorted = {
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.keep-sorted;
      description = "keep-sorted CLI; sorting options belong in source annotations.";
    };
    check.package = lib.mkOption {
      type = lib.types.package;
      default = hook;
      description = "Read-only annotated-block sorting check from the consumer's native Prek config.";
    };
  };
}
