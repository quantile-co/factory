{ lib, pkgs, ... }:
{
  options.quantile-co.factory.shellcheck = {
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.shellcheck;
      description = "ShellCheck CLI for shell scripts and Actionlint's embedded-script checks.";
    };
    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/shellcheck/.shellcheckrc;
      description = "ShellCheck configuration template.";
    };
  };
}
