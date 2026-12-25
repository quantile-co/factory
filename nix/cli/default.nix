{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.quantile-co.factory.files;
in
{
  options.quantile-co.factory.cli.package = lib.mkOption {
    type = lib.types.package;
    # The released factory binary from npm, pinned by SHA-256. Bun links it
    # against the system loader at /lib64, so Nix points it at glibc's.
    default = pkgs.stdenvNoCC.mkDerivation (finalAttrs: {
      pname = "factory-cli";
      version = "0.9.0";
      src = pkgs.fetchurl {
        url = "https://registry.npmjs.org/@quantile-co/factory-cli/-/factory-cli-${finalAttrs.version}.tgz";
        hash = "sha256-QWABLISqsyUb0VTlux+RwsFUwkcWNiQ/dxyIYs2/gsc=";
      };
      nativeBuildInputs = [ pkgs.patchelf ];
      dontBuild = true;
      # Stripping or rewriting more than the interpreter breaks the bundle
      # Bun appends to the binary.
      dontStrip = true;
      dontPatchELF = true;
      installPhase = ''
        runHook preInstall
        install -Dm755 dist/factory "$out/bin/factory"
        patchelf --set-interpreter ${pkgs.stdenv.cc.bintools.dynamicLinker} "$out/bin/factory"
        install -Dm644 LICENSE "$out/share/licenses/factory-cli/LICENSE"
        runHook postInstall
      '';
      meta = {
        description = "Quantile Factory's repository commands";
        homepage = "https://github.com/quantile-co/factory";
        license = lib.licenses.mit;
        mainProgram = "factory";
        platforms = [ "x86_64-linux" ];
        sourceProvenance = [ lib.sourceTypes.binaryNativeCode ];
      };
    });
    description = "The released factory CLI, which the development shell puts on PATH.";
  };
  # Managed files: the manifest `factory files` reads and the shell hook that
  # writes them when the development shell opens, before pnpm install.
  options.quantile-co.factory.files = {
    entries = lib.mkOption {
      type = lib.types.attrsOf (
        lib.types.submodule {
          options = {
            source = lib.mkOption {
              type = lib.types.path;
              description = "Store-backed file or directory source.";
            };
            mode = lib.mkOption {
              type = lib.types.enum [
                "copy"
                "seed"
              ];
              description = "Exact copy or repository-owned seed.";
            };
          };
        }
      );
      default = { };
      description = "Explicit native destinations, sources and ownership modes.";
    };
    manifestFile = lib.mkOption {
      type = lib.types.package;
      readOnly = true;
      default = pkgs.writeText "factory-files.json" (
        builtins.toJSON (
          lib.mapAttrsToList (name: entry: {
            inherit name;
            inherit (entry) mode;
            source = "${entry.source}";
          }) cfg.entries
        )
      );
      description = "The entries as the manifest `factory files` and factory check's files check read.";
    };
    shellHook = lib.mkOption {
      type = lib.types.lines;
      default = ''
        export QUANTILE_FACTORY_FILES=${cfg.manifestFile}
        (
          root="$(${lib.getExe pkgs.git} rev-parse --show-toplevel)" || exit
          cd "$root" || exit
          ${lib.getExe config.quantile-co.factory.cli.package} files write
        ) || return
      '';
      description = "Opt-in managed-file reconciliation from the runtime checkout root.";
    };
  };
}
