{ lib, pkgs, ... }:
let
  root = ../..;
  # Every package in the workspace, which pnpm needs a manifest for to read
  # the lockfile.
  workspace =
    map (name: "packages/ts/${name}") (lib.attrNames (builtins.readDir (root + "/packages/ts")))
    ++ map (name: "apps/ts/cli/platforms/${name}") (
      lib.attrNames (builtins.readDir (root + "/apps/ts/cli/platforms"))
    )
    ++ [
      "apps/ts/amp"
      "apps/ts/cli"
      "apps/ts/worker"
    ];
  # The domains Web's routes load, which Next compiles from their source:
  # check and every domain check uses.
  domains = [
    "artifacts"
    "caches"
    "check"
    "config"
    "github"
    "runner"
    "telemetry"
    "utils"
  ];
  src = lib.fileset.toSource {
    inherit root;
    fileset = lib.fileset.unions (
      [
        (root + "/package.json")
        (root + "/pnpm-lock.yaml")
        (root + "/pnpm-workspace.yaml")
        (root + "/.pnpmfile.mjs")
        (root + "/tsconfig.base.json")
        (root + "/apps/ts/web")
      ]
      ++ map (directory: root + "/${directory}/package.json") workspace
      ++ map (name: root + "/packages/ts/${name}/src") domains
    );
  };
  # Next's standalone server and its traced packages, built from the
  # lockfile: pnpm installs Web's dependencies, pinned by one hash.
  standalone = pkgs.stdenvNoCC.mkDerivation (finalAttrs: {
    pname = "factory-web";
    version = (lib.importJSON (root + "/apps/ts/web/package.json")).version;
    inherit src;
    # Web and the domains it compiles, each with its own dependencies.
    pnpmWorkspaces = [
      "@quantile-co/factory-web"
    ]
    ++ map (name: "@quantile-co/factory-${name}") domains;
    pnpmDeps = pkgs.fetchPnpmDeps {
      inherit (finalAttrs)
        pname
        version
        src
        pnpmWorkspaces
        ;
      inherit (pkgs) pnpm;
      fetcherVersion = 5;
      hash = "sha256-LHLhU3Ny53NaWwHPEWbR47SkVcyDb3h24tcpjAqHWXQ=";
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
      cp -r apps/ts/web/.next/standalone "$out"
      cp -r apps/ts/web/.next/static "$out/apps/ts/web/.next/static"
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
          "/app/apps/ts/web/server.js"
        ];
        WorkingDir = "/app/apps/ts/web";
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
