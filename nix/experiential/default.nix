{ lib, pkgs, ... }:
let
  lock = builtins.fromJSON (builtins.readFile ./wheels.json);
  system = pkgs.stdenv.hostPlatform.system;
  wheels = lib.mapAttrsToList (_: source: {
    name = builtins.baseNameOf source.url;
    path = pkgs.fetchurl source;
  }) (lock.common // lock.systems.${system});
  wheelhouse = pkgs.linkFarm "experiential-wheels-${lock.version}" wheels;
in
{
  options.quantile-co.factory.experiential.package = lib.mkOption {
    type = lib.types.package;
    description = "Pinned Experiential administration CLI (exp).";
    default = pkgs.stdenvNoCC.mkDerivation {
      pname = "experiential";
      inherit (lock) version;
      dontUnpack = true;
      nativeBuildInputs = [
        pkgs.uv
        pkgs.makeWrapper
      ];
      installPhase = ''
        runHook preInstall
        export UV_NO_CONFIG=1 UV_OFFLINE=1 UV_CACHE_DIR="$TMPDIR/uv-cache"
        uv venv --python ${pkgs.python312}/bin/python3 "$out/libexec/exp"
        uv pip install --python "$out/libexec/exp/bin/python" --no-index --only-binary :all: \
          --find-links ${wheelhouse} 'experiential==${lock.version}'
        mkdir -p "$out/bin"
        makeWrapper "$out/libexec/exp/bin/exp" "$out/bin/exp" \
          ${lib.optionalString pkgs.stdenv.isLinux "--prefix LD_LIBRARY_PATH : ${
            lib.makeLibraryPath [
              pkgs.stdenv.cc.cc.lib
              pkgs.zlib
            ]
          }"} \
          --unset PYTHONPATH --unset PYTHONHOME --set PYTHONNOUSERSITE 1
        runHook postInstall
      '';
      doInstallCheck = true;
      installCheckPhase = ''
        HOME="$TMPDIR" "$out/bin/exp" --help > /dev/null
      '';
      meta = {
        description = "Experiential administration CLI";
        homepage = "https://github.com/experientiallabs/experiential";
        license = lib.licenses.asl20;
        mainProgram = "exp";
        platforms = builtins.attrNames lock.systems;
      };
    };
  };
}
