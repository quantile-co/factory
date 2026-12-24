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
  # Each inventory entry names one rule, by its full id, in one rule file;
  # the pack takes that rule under the full id and fails unless exactly one
  # rule matches.
  packs =
    pkgs.runCommand "semgrep-packs"
      {
        nativeBuildInputs = [
          pkgs.jq
          pkgs.yq-go
        ];
      }
      ''
        mkdir "$out"
        jq -r 'keys[]' ${inventory} | while read -r pack; do
          [[ $pack =~ ^[a-z0-9-]+$ ]] || { echo "Invalid rule-pack name" >&2; exit 1; }
          jq -r --arg pack "$pack" '.[$pack] | to_entries[] | "\(.key)\t\(.value)"' ${inventory} |
            while IFS=$'\t' read -r id path; do
              case "/$path/" in
                //* | */../*) echo "Rule path escapes pinned source" >&2; exit 1 ;;
              esac
              yq --output-format json . ${rulesSource}/"$path" |
                jq -c --arg id "$id" --arg pack "$pack" --arg path "$path" '
                  if (.rules | type) != "array" then error("No rules in \($path)") else . end
                  | [.rules[] | . as $rule | select($id == $rule.id or ($id | endswith("." + $rule.id)))]
                  | if length != 1 then error("\($pack): expected exactly one \($id) in \($path)") else .[0] | .id = $id end'
            done | jq -s '{ rules: . }' | yq --prettyPrint --output-format yaml . > "$out/$pack.yaml"
        done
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
