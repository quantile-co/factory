{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.quantile-co.factory.codecharta;
in
{
  options.quantile-co.factory.codecharta = {
    jdk = lib.mkOption {
      type = lib.types.package;
      default = pkgs.jdk25_headless;
      defaultText = lib.literalExpression "pkgs.jdk25_headless";
      description = "Java runtime that runs CodeCharta's analysis, which needs Java 22 or newer.";
    };
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.stdenvNoCC.mkDerivation (finalAttrs: {
        pname = "codecharta-analysis";
        version = "2.5.0";
        # CodeCharta's own release: its start script and one jar that holds
        # every parser, with their native libraries for each platform.
        src = pkgs.fetchurl {
          url = "https://github.com/MaibornWolff/codecharta/releases/download/ana-${finalAttrs.version}/codecharta-analysis-${finalAttrs.version}.tar";
          hash = "sha256-Vtec6jClPjaDMvDQsv3Uj+KbdL1wTn9TVdhx962o0bc=";
        };
        nativeBuildInputs = [ pkgs.makeWrapper ];
        dontBuild = true;
        installPhase = ''
          runHook preInstall
          install -Dm755 bin/ccsh "$out/share/codecharta-analysis/bin/ccsh"
          install -Dm644 lib/ccsh-${finalAttrs.version}.jar -t "$out/share/codecharta-analysis/lib"
          install -Dm644 LICENSE.md "$out/share/licenses/codecharta-analysis/LICENSE.md"
          patchShebangs "$out/share/codecharta-analysis/bin/ccsh"
          # The start script needs a few common tools; CodeCharta reads the
          # history with the repository's own Git when there is one.
          makeWrapper "$out/share/codecharta-analysis/bin/ccsh" "$out/bin/ccsh" \
            --set JAVA_HOME ${cfg.jdk} \
            --prefix PATH : ${
              lib.makeBinPath [
                pkgs.coreutils
                pkgs.findutils
                pkgs.gnused
              ]
            } \
            --suffix PATH : ${lib.makeBinPath [ pkgs.git ]}
          runHook postInstall
        '';
        meta = {
          description = "CodeCharta's analysis shell: maps a codebase and merges other numbers into the map";
          homepage = "https://github.com/MaibornWolff/codecharta";
          license = lib.licenses.bsd3;
          sourceProvenance = [ lib.sourceTypes.binaryBytecode ];
          mainProgram = "ccsh";
          platforms = lib.platforms.unix;
        };
      });
      description = "CodeCharta analysis (ccsh): factory build codecharta maps the repository with it.";
    };
    ignoreFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/codecharta/.dlcignore;
      description = "Seed for .dlcignore: the words CodeCharta's word view leaves out, which it reads from the repository's root.";
    };
  };
}
