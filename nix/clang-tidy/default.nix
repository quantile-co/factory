{ lib, pkgs, ... }:
{
  options.quantile-co.factory.clang-tidy = {
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.clang-tools;
      description = "clang-tidy from the selected Clang tools release; factory check needs compile_commands.json.";
    };
    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/clang-tidy/.clang-tidy;
      description = "Native clang-tidy policy template.";
    };
  };
}
