{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.quantile-co.factory.oxfmt;
in
{
  options.quantile-co.factory.oxfmt = {
    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/oxfmt/default.json;
      description = "Oxfmt configuration template; callers select the CLI.";
    };
    formatFile = lib.mkOption {
      type = lib.types.functionTo (lib.types.functionTo lib.types.package);
      default =
        name: source:
        pkgs.runCommand name { nativeBuildInputs = [ pkgs.oxfmt ]; } ''
          oxfmt --config=${cfg.configFile} \
            --stdin-filepath=${lib.escapeShellArg name} < "${source}" > "$out"
        '';
      description = "Format a store-backed source for a native destination filename without modifying the input.";
    };
  };
}
