{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.quantile-co.factory.qlty;
  # Qlty's own release builds. The Linux ones are static, so they run on any
  # Linux, not only on Nix. Each hash is the release's .sha256 file.
  platforms = {
    x86_64-linux = {
      target = "x86_64-unknown-linux-musl";
      hash = "sha256-9LqQReby/rpqmNyjZB5mGwYE8lNKb4AzCVl/VtHKmTE=";
    };
    aarch64-linux = {
      target = "aarch64-unknown-linux-musl";
      hash = "sha256-HlaOVQkmxeGY4ZWbPvDtqjKbpm8oFRuTfN3B5oMEVws=";
    };
    x86_64-darwin = {
      target = "x86_64-apple-darwin";
      hash = "sha256-OkDDuOy1FujvYfE2ZOvss8gwpNvq6kS+SSJCD2B+oWY=";
    };
    aarch64-darwin = {
      target = "aarch64-apple-darwin";
      hash = "sha256-CSqvG5LQMlj1A2Asrk9FWHeQPjRhzoFSUkK3sR0+Fwo=";
    };
  };
in
{
  options.quantile-co.factory.qlty = {
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.stdenvNoCC.mkDerivation (finalAttrs: {
        pname = "qlty";
        version = "0.682.1";
        src = pkgs.fetchurl {
          url = "https://github.com/qltysh/qlty/releases/download/v${finalAttrs.version}/qlty-${
            platforms.${pkgs.stdenv.hostPlatform.system}.target
          }.tar.xz";
          inherit (platforms.${pkgs.stdenv.hostPlatform.system}) hash;
        };
        dontBuild = true;
        dontStrip = true;
        installPhase = ''
          runHook preInstall
          install -Dm755 qlty "$out/bin/qlty"
          install -Dm644 LICENSE.md "$out/share/licenses/qlty/LICENSE.md"
          runHook postInstall
        '';
        meta = {
          description = "Code quality CLI: metrics and smells for each file";
          homepage = "https://github.com/qltysh/qlty";
          # Business Source License 1.1. It allows every use but offering
          # Qlty's features to third parties as a code quality service or
          # building an AI coding service with it. Factory measures its
          # own repositories with it.
          license = lib.licenses.bsl11;
          sourceProvenance = [ lib.sourceTypes.binaryNativeCode ];
          mainProgram = "qlty";
          platforms = builtins.attrNames platforms;
        };
      });
      description = "Qlty CLI: factory check's qlty-smells check runs its smells, and the code map reads its metrics.";
    };
    exclude = lib.mkOption {
      type = lib.types.listOf lib.types.nonEmptyStr;
      default = [ ];
      example = [ "vendor/**" ];
      description = "More files Qlty skips, as glob patterns from the repository root, after the ones the template lists.";
    };
    configFile = lib.mkOption {
      type = lib.types.path;
      default =
        let
          template = builtins.readFile ../../etc/qlty/qlty.toml;
          last = "  \".semgrep/**\",\n]\n";
        in
        assert lib.assertMsg (lib.hasInfix last template) "Qlty template's exclude list changed";
        builtins.toFile "qlty.toml" (
          builtins.replaceStrings
            [ last ]
            [
              (
                "  \".semgrep/**\",\n"
                + lib.concatMapStrings (pattern: "  ${builtins.toJSON pattern},\n") cfg.exclude
                + "]\n"
              )
            ]
            template
        );
      description = "Qlty configuration: the files Qlty skips and the smells it reports.";
    };
    ignoreFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/qlty/.gitignore;
      description = "Keeps what Qlty writes under .qlty out of Git.";
    };
  };
}
