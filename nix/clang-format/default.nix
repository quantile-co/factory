{ lib, pkgs, ... }:
{
  options.quantile-co.factory.clang-format = {
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.clang-tools;
      description = "clang-format and clang-tidy from the selected Clang tools release.";
    };
    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/clang-format/.clang-format;
      description = "Native clang-format policy template.";
    };
  };
}
