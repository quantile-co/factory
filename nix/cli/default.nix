{ lib, pkgs, ... }:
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
}
