{
  config,
  lib,
  options,
  ...
}:
let
  cfg = config.quantile-co.factory.github.workflows;
  indent =
    spaces: value:
    lib.concatMapStrings (
      line: (if line == "" then "" else lib.concatStrings (lib.replicate spaces " ") + line) + "\n"
    ) (lib.splitString "\n" (lib.removeSuffix "\n" value));
  goCachePaths =
    source:
    if cfg.goCaches then
      builtins.replaceStrings
        [ "            .turbo/cache\n" ]
        [
          "            .turbo/cache\n            /home/runner/.cache/go-build\n            /home/runner/go/pkg/mod\n"
        ]
        source
    else
      source;
  # Native ordinary workflows are public-safe. Only the internal opt-in adds
  # a workspace volume and remote cache reads. Neither ordinary job publishes.
  ordinaryWorkflow =
    phase:
    let
      source = builtins.readFile (../../../etc/github/workflows + "/${phase}.yaml");
      check = phase == "check";
      admission =
        if check then
          "github.event_name != 'pull_request' || github.event.pull_request.head.repo.id == github.event.repository.id"
        else
          "github.event_name == 'workflow_dispatch' && github.ref_type == 'branch'";
      gate =
        if check then
          "    name: All\n"
        else
          "    if: github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'\n";
      install = "      - name: Install Nix\n";
      volume = indent 6 ''
        - name: Mount workflow caches
          uses: namespacelabs/nscloud-cache-action@1124a6f3ce44e5cf84cc22111530961f4d2a15f9 # v1
          with:
            path: |
              /nix
              /home/runner/.cache/pnpm-store
              .turbo/cache
            spacectl-version: 0.12.3
            spacectl-system-binary: ignore
      '';
      localCache = "          TURBO_CACHE: local:rw\n";
    in
    if cfg.context == "public" then
      source
    else
      assert lib.all (marker: lib.length (lib.splitString marker source) == 2) [
        gate
        install
        localCache
      ];
      builtins.replaceStrings
        [ gate install localCache ]
        [
          ((lib.optionalString check gate) + "    if: ${admission}\n")
          ((goCachePaths volume) + "\n" + install)
          (
            "          TURBO_TOKEN: \${{ secrets.TURBO_TOKEN }}\n"
            + "          TURBO_CACHE: \${{ secrets.TURBO_TOKEN && 'local:rw,remote:r' || 'local:rw' }}\n"
          )
        ]
        source;
  loadTaskShell =
    builtins.replaceStrings
      [ "\"$direnv\" exec . pnpm run github:" ]
      [
        (
          "shell=$(\"$direnv\" export bash)\n"
          + "          eval \"$shell\"\n          unset shell\n          pnpm run github:"
        )
      ];
  # Each Nix output goes to one cache. Public repositories push to Cachix: the
  # runner profile's egress policy injects its writer token. Private ones push
  # only to Namespace and read Cachix: their withNixCache wrapper reads the
  # Namespace Nix cache with the runner's credentials and, when the job can
  # request a GitHub OIDC token, reveals the Vault signing key just to sign and
  # publish.
  nixcache = config.quantile-co.factory.nixcache;
  namespaceNix = cfg.nixCache == "namespace";
  cachixWriter =
    "          # The runner profile's egress policy injects the Cachix writer token\n"
    + "          # for cachix.org; the action pushes only when authToken is set.\n"
    + "          authToken: injected-by-namespace-egress\n";
  cacheJob =
    source:
    let
      marker = lib.findFirst (value: lib.hasInfix value source) null (
        map (name: "      - name: ${name}\n        env:\n") [
          "Run checks"
          "Run checks, then tests"
          "Build"
          "Plan"
          "Apply"
        ]
      );
      value = builtins.toJSON;
    in
    assert lib.assertMsg (
      namespaceNix -> cfg.turboCache == "namespace"
    ) "The Namespace Nix cache needs the Namespace Turbo cache";
    if cfg.turboCache == "local" then
      source
    else
      assert lib.assertMsg (
        !namespaceNix || nixcache.publicKey != "" && nixcache.tenant != "" && nixcache.signingSecret != ""
      ) "Namespace Nix cache needs nixcache.publicKey, tenant and signingSecret";
      assert lib.assertMsg (marker != null) "Workflow task environment changed";
      assert lib.assertMsg (namespaceNix -> lib.hasInfix cachixWriter source) "Cachix step changed";
      # The wrapper issues a short-lived Turbo token from the runner's
      # identity, so no job references a stored TURBO_TOKEN.
      builtins.replaceStrings
        [
          cachixWriter
          marker
          "direnv exec . pnpm run check\n"
          "          TURBO_TOKEN: \${{ secrets.TURBO_TOKEN }}\n"
          "          TURBO_CACHE: \${{ secrets.TURBO_TOKEN && 'local:rw,remote:r' || 'local:rw' }}\n"
          "          TURBO_CACHE: local:rw\n"
          "          export TURBO_CACHE=local:rw\n          if [ -n \"$TURBO_TOKEN\" ]; then\n            export TURBO_CACHE=local:rw,remote:rw\n          fi\n"
        ]
        [
          (lib.optionalString (!namespaceNix) cachixWriter)
          (
            marker
            + "          NIX_CACHE_PROVIDER: ${cfg.nixCache}\n"
            + lib.optionalString namespaceNix (
              "          NIX_CACHE_PUBLIC_KEY: ${value nixcache.publicKey}\n"
              + "          NIX_CACHE_TENANT: ${value nixcache.tenant}\n"
              + "          NIX_CACHE_SIGNING_SECRET: ${value nixcache.signingSecret}\n"
            )
          )
          "direnv exec . pnpm run github:check\n"
          ""
          ""
          ""
          ""
        ]
        source;
  # Fork jobs receive no OIDC token whatever the request.
  idToken =
    source:
    if cfg.nixCache == "cachix" || lib.hasInfix "  id-token: write\n" source then
      source
    else
      let
        permissions = "\npermissions:\n  contents: read\n";
      in
      assert lib.assertMsg (lib.hasInfix permissions source) "Workflow permissions changed";
      builtins.replaceStrings [ permissions ] [ (permissions + "  id-token: write\n") ] source;
  hindsightJob =
    phase: source:
    if
      !(options.quantile-co.factory.hindsight.bankId.isDefined or false)
      || !(builtins.elem phase [
        "plan"
        "apply"
      ])
    then
      source
    else
      let
        marker = "          GH_REPO_TOKEN: \${{ secrets.GH_REPO_TOKEN }}\n";
      in
      assert lib.assertMsg (lib.hasInfix marker source)
        "Workflow provider credential environment changed";
      builtins.replaceStrings
        [ marker "        run: |\n" "          pnpm run github:" ]
        [
          (marker + "          HINDSIGHT_API_TOKEN: \${{ secrets.HINDSIGHT_API_TOKEN }}\n")
          "        run: |\n          export -n HINDSIGHT_API_TOKEN\n"
          "          export HINDSIGHT_API_TOKEN\n          pnpm run github:"
        ]
        (loadTaskShell source);
  render =
    name: source: layers:
    let
      # Select the two native job blocks without reserializing the YAML layout.
      parts = lib.splitString "\njobs:\n" (builtins.readFile source);
      sections = lib.splitString "\n  application:\n" (builtins.elemAt parts 1);
      jobs = {
        infrastructure = builtins.head sections;
        application = "  application:\n" + builtins.elemAt sections 1;
      };
      choices = "          - infrastructure\n          - application\n";
      header = builtins.head parts;
      selectedHeader =
        builtins.replaceStrings
          [ "        default: infrastructure\n" choices ]
          [
            "        default: ${builtins.head layers}\n"
            (lib.concatMapStrings (layer: "          - ${layer}\n") layers)
          ]
          header;
    in
    assert lib.assertMsg (
      layers != [ ] && lib.length layers == lib.length (lib.unique layers)
    ) "Select distinct workflow layers.";
    assert lib.assertMsg (
      lib.length parts == 2
      && lib.length sections == 2
      && lib.hasInfix choices header
      && lib.hasInfix "        default: infrastructure\n" header
    ) "Workflow template sections changed.";
    builtins.toFile name (
      idToken selectedHeader
      + "\njobs:\n"
      + lib.concatStringsSep "\n" (
        map (
          layer:
          let
            phase = lib.removeSuffix ".yaml" name;
          in
          hindsightJob phase (cacheJob jobs.${layer})
        ) layers
      )
    );
in
{
  options.quantile-co.factory.github.workflows = {
    context = lib.mkOption {
      type = lib.types.enum [
        "public"
        "internal"
      ];
      default = "public";
      description = "Ordinary CI trust context. Internal repositories opt into ordinary cache reads without a GitHub environment; platform admission and runner isolation are separate requirements.";
    };
    codeQuality.configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../../etc/github/workflows/github-code-quality.yaml;
      description = "Scheduled workflow for synchronizing open Standard findings to one issue.";
    };
    nixCache = lib.mkOption {
      type = lib.types.enum [
        "cachix"
        "namespace"
      ];
      default = "cachix";
      description = "Where every Check/Test/Build/Plan/Apply job publishes Nix outputs. Public repositories use cachix. Private repositories use namespace: they sign and publish to the Namespace cache only and read Cachix; it needs nixcache.publicKey, tenant and signingSecret.";
    };
    turboCache = lib.mkOption {
      type = lib.types.enum [
        "local"
        "namespace"
      ];
      default = if cfg.nixCache == "namespace" then "namespace" else "local";
      description = "Remote Turbo cache. namespace gives every Check/Test/Build/Plan/Apply task a short-lived Namespace Turbo token from the runner's identity through the github:check, github:test and github:<phase> tasks; the namespace Nix cache requires it.";
    };
    layers = lib.mkOption {
      type = lib.types.listOf (
        lib.types.enum [
          "infrastructure"
          "application"
        ]
      );
      default = [
        "infrastructure"
        "application"
      ];
      description = "Default jobs offered by Build/Plan/Apply; each dispatch selects exactly one layer.";
    };
    goCaches = lib.mkOption {
      type = lib.types.bool;
      default = false;
      description = "Mount Go caches in internal Check and Test jobs that run Go outside Nix builds.";
    };
    check.configFile = lib.mkOption {
      type = lib.types.path;
      default = builtins.toFile "check.yaml" (idToken (cacheJob (ordinaryWorkflow "check")));
      description = "Check workflow.";
    };
    test.configFile = lib.mkOption {
      type = lib.types.path;
      default = builtins.toFile "test.yaml" (idToken (cacheJob (ordinaryWorkflow "test")));
      description = "Test workflow.";
    };
    build.layers = lib.mkOption {
      type = lib.types.listOf (
        lib.types.enum [
          "infrastructure"
          "application"
        ]
      );
      default = cfg.layers;
      description = "Build jobs when artifact layers differ from deployment layers.";
    };
    build.configFile = lib.mkOption {
      type = lib.types.path;
      default = render "build.yaml" ../../../etc/github/workflows/build.yaml cfg.build.layers;
      description = "Build workflow.";
    };
    plan.configFile = lib.mkOption {
      type = lib.types.path;
      default = render "plan.yaml" ../../../etc/github/workflows/plan.yaml cfg.layers;
      description = "Plan workflow.";
    };
    apply.configFile = lib.mkOption {
      type = lib.types.path;
      default = render "apply.yaml" ../../../etc/github/workflows/apply.yaml cfg.layers;
      description = "Apply workflow.";
    };
  };
}
