{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.quantile-co.factory.prek;
in
{
  options.quantile-co.factory.prek = {
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.prek;
      description = "Prek hook runner.";
    };
    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/prek/.pre-commit-config.yaml;
      description = "Prek hook configuration template.";
    };
    withPrePush = lib.mkOption {
      type = lib.types.functionTo lib.types.path;
      default =
        ids:
        let
          selected =
            if builtins.isList ids && lib.all builtins.isString ids then
              lib.unique ids
            else
              throw "prek.withPrePush expects a list of hook IDs";
        in
        pkgs.runCommand "pre-commit-config.yaml" { nativeBuildInputs = [ pkgs.yq-go ]; } ''
          set -euo pipefail
          cp -- "${cfg.configFile}" "$out"
          chmod u+w "$out"
          ${lib.concatMapStringsSep "\n" (id: ''
            export HOOK_ID=${lib.escapeShellArg id}
            count=$(yq -r '[.repos[].hooks[] | select(.id == strenv(HOOK_ID))] | length' "$out")
            if [ "$count" != 1 ]; then
              echo "Expected one native Prek hook with ID $HOOK_ID, found $count." >&2
              exit 1
            fi
            if yq -e '.repos[].hooks[] | select(.id == strenv(HOOK_ID)) | .stages | contains(["pre-push"])' "$out" > /dev/null; then
              :
            elif yq -e '.repos[].hooks[] | select(.id == strenv(HOOK_ID)) | select((.stages // []) | length == 0) | .id' "$out" > /dev/null &&
                yq -e '.default_stages | contains(["pre-push"])' "$out" > /dev/null; then
              :
            elif yq -e '.repos[].hooks[] | select(.id == strenv(HOOK_ID)) | select((.stages | length) == 1 and (.stages | contains(["manual"]))) | .id' "$out" > /dev/null; then
              yq -i '(.repos[].hooks[] | select(.id == strenv(HOOK_ID))).stages = ["pre-push"]' "$out"
            else
              echo "Only manual checks can be enabled for pre-push: $HOOK_ID" >&2
              exit 1
            fi
          '') selected}
        '';
      description = "Enable selected manual checks at pre-push.";
    };
    tools.package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.python3Packages.pre-commit-hooks;
      description = "pre-commit-hooks executables the native Prek hook template and factory check's json check run.";
    };
  };
}
