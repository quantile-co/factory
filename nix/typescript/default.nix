{
  config,
  lib,
  pkgs,
  ...
}:
{
  options.quantile-co.factory.typescript = {
    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/typescript/tsconfig.base.json;
      description = "TypeScript base configuration template: the compiler options every app and package extends.";
    };

    buildConfigFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/typescript/tsconfig.build.json;
      description = "TypeScript build configuration template: the options each package's tsconfig.build.json extends to write dist.";
    };

    withOverrides = lib.mkOption {
      type = lib.types.functionTo lib.types.package;
      default =
        overrides:
        let
          base = builtins.fromJSON (builtins.readFile config.quantile-co.factory.typescript.configFile);
          source = pkgs.writeText "tsconfig.json" (builtins.toJSON (lib.recursiveUpdate base overrides));
        in
        config.quantile-co.factory.oxfmt.formatFile "tsconfig.json" source;
      description = "Render TypeScript configuration with project overrides.";
    };
  };
}
