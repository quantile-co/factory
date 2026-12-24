{
  lib,
  pkgs,
  rulesSource,
  ...
}:
let
  # Registry packs are curated selections, not language directories. This inventory
  # preserves their exact membership; lock updates fail if a selected rule vanishes.
  inventory = ../../etc/semgrep/packs.json;
  packNames = builtins.attrNames (builtins.fromJSON (builtins.readFile inventory));
  packs =
    pkgs.runCommand "semgrep-packs"
      {
        nativeBuildInputs = [
          pkgs.nodejs_26
          pkgs.yq-go
        ];
      }
      ''
        node --input-type=module - ${inventory} ${rulesSource} "$out" <<'JS'
        import { assemblePacks } from "${../../packages/shared/src/nix/semgrep.ts}";
        assemblePacks(...process.argv.slice(2));
        JS
      '';
in
{
  options.quantile-co.factory.semgrep = {
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.semgrep;
      description = "Semgrep CLI.";
    };

    packs = lib.mkOption {
      type = lib.types.attrsOf lib.types.path;
      default = lib.genAttrs packNames (name: "${packs}/${name}.yaml");
      description = "Pinned local rule configurations, keyed by registry pack name.";
    };

    rulesDir = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/semgrep/rules;
      description = "Semgrep rules directory.";
    };

    ignoreFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/semgrep/.semgrepignore;
      description = "Semgrep ignore template.";
    };

    test.fixturesDir = lib.mkOption {
      type = lib.types.path;
      default = ./fixtures;
      description = "Native annotated rule fixtures; select separately from runtime rule configuration.";
    };
  };
}
