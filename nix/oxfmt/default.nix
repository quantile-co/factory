{
  config,
  lib,
  pkgs,
  ...
}:
{
  options.quantile-co.factory.oxfmt = {
    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/oxfmt/default.json;
      description = "Oxfmt configuration for .oxfmtrc.json and managed renderers.";
    };
    formatFile = lib.mkOption {
      type = lib.types.functionTo (lib.types.functionTo lib.types.package);
      default =
        name: source:
        pkgs.runCommand name { nativeBuildInputs = [ pkgs.oxfmt ]; } ''
          oxfmt --config "${config.quantile-co.factory.oxfmt.configFile}" \
            --stdin-filepath ${lib.escapeShellArg name} < "${source}" > "$out"
        '';
      description = "Format a store-backed source for a native destination filename without modifying the input.";
    };
  };
}
