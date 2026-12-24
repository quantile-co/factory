{ lib, pkgs, ... }:
let
  root = ../..;
  # The workspace manifests pnpm needs to read the lockfile, and the source
  # Web builds from: itself and the Shared modules it imports as #shared/*.
  src = lib.fileset.toSource {
    inherit root;
    fileset = lib.fileset.unions (
      [
        (root + "/package.json")
        (root + "/pnpm-lock.yaml")
        (root + "/pnpm-workspace.yaml")
        (root + "/tsconfig.json")
        (root + "/apps/web")
        (root + "/packages/shared/src")
      ]
      ++ map (directory: root + "/${directory}/package.json") [
        "apps/amp"
        "apps/cli"
        "apps/worker"
        "packages/shared"
      ]
    );
  };
  # Next's standalone server and its traced packages, built from the
  # lockfile: pnpm installs Web's dependencies, pinned by one hash.
  standalone = pkgs.stdenvNoCC.mkDerivation (finalAttrs: {
    pname = "factory-web";
    version = (lib.importJSON (root + "/apps/web/package.json")).version;
    inherit src;
    pnpmWorkspaces = [ "@quantile-co/factory-web" ];
    pnpmDeps = pkgs.fetchPnpmDeps {
      inherit (finalAttrs)
        pname
        version
        src
        pnpmWorkspaces
        ;
      inherit (pkgs) pnpm;
      fetcherVersion = 5;
      hash = "sha256-B9Pq7xb2eELQY4Z/9K/Jt4ey+ScBiXZ3uJ1TlohPva0=";
    };
    nativeBuildInputs = [
      pkgs.nodejs_26
      pkgs.pnpm
      pkgs.pnpmConfigHook
    ];
    env.NEXT_TELEMETRY_DISABLED = "1";
    buildPhase = ''
      runHook preBuild
      pnpm --filter @quantile-co/factory-web exec next build
      runHook postBuild
    '';
    installPhase = ''
      runHook preInstall
      cp -r apps/web/.next/standalone "$out"
      cp -r apps/web/.next/static "$out/apps/web/.next/static"
      runHook postInstall
    '';
  });
in
{
  options.quantile-co.factory.web.image = lib.mkOption {
    type = lib.types.package;
    default = pkgs.dockerTools.buildLayeredImage {
      name = "factory-web";
      tag = standalone.version;
      contents = [ pkgs.cacert ];
      extraCommands = "cp -r ${standalone} app";
      config = {
        Cmd = [
          (lib.getExe pkgs.nodejs_26)
          "/app/apps/web/server.js"
        ];
        WorkingDir = "/app/apps/web";
        Env = [
          "NODE_ENV=production"
          "PORT=3000"
          "HOSTNAME=0.0.0.0"
        ];
        ExposedPorts."3000/tcp" = { };
        # Links the ghcr.io package to the repository, whose access it takes.
        Labels."org.opencontainers.image.source" = "https://github.com/quantile-co/factory";
      };
    };
    description = "The factory GitHub App's OCI image: Next's standalone server, built from Factory's lockfile, run by the pinned Node.";
  };
}
