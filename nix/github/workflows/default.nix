{
  config,
  lib,
  ...
}:
let
  cfg = config.quantile-co.factory.github.workflows;
  indent =
    spaces: value:
    lib.concatMapStrings (
      line: (if line == "" then "" else lib.concatStrings (lib.replicate spaces " ") + line) + "\n"
    ) (lib.splitString "\n" (lib.removeSuffix "\n" value));
  # Namespace completes runner enrollment before workflow steps. The image
  # provides the executable and completion hook, not a second startup hook.
  withCollector =
    source:
    let
      checkout = "      - name: Check out repository\n";
    in
    if cfg.context != "internal" then
      source
    else
      assert lib.hasInfix checkout source;
      builtins.replaceStrings
        [ checkout ]
        [
          (
            "      - name: Start OpenTelemetry Collector\n        run: /opt/factory-github/bin/job-started.sh\n\n"
            + checkout
          )
        ]
        source;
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
  # an environment, a workspace volume and access to a nonprod cache token.
  ordinaryWorkflow =
    phase:
    let
      source = withCollector (builtins.readFile (../../../etc/github/workflows + "/${phase}.yaml"));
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
      mode = if check then "r" else "rw";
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
          ((lib.optionalString check gate) + "    if: ${admission}\n    environment: nonprod\n")
          ((goCachePaths volume) + "\n" + install)
          (
            "          TURBO_TOKEN: \${{ secrets.TURBO_TOKEN }}\n"
            + "          TURBO_CACHE: \${{ secrets.TURBO_TOKEN && 'local:rw,remote:${mode}' || 'local:rw' }}\n"
          )
        ]
        source;
  cachixSetup = indent 6 ''
    - name: Set up Cachix
      uses: cachix/cachix-action@38b082610b782e7e93e209c35fd730d399dee866 # v17
      with:
        name: ''${{ github.repository_owner }}
        authToken: ''${{ secrets.CACHIX_AUTH_TOKEN }}
        useDaemon: false
  '';
  loadTaskShell =
    builtins.replaceStrings
      [ "\"$direnv\" exec . pnpm run github:" ]
      [
        (
          "shell=$(env -u NIX_CACHE_PRIVATE_KEY \"$direnv\" export bash)\n"
          + "          eval \"$shell\"\n          unset shell\n          pnpm run github:"
        )
      ];
  cacheJob =
    source:
    let
      marker = lib.findFirst (value: lib.hasInfix value source) null (
        map (name: "      - name: ${name}\n        env:\n") [
          "Build"
          "Plan"
          "Apply"
        ]
      );
    in
    if cfg.nixCache == "cachix" then
      source
    else
      assert lib.assertMsg (lib.hasInfix cachixSetup source) "Workflow Cachix setup changed";
      assert lib.assertMsg (marker != null) "Workflow task environment changed";
      loadTaskShell (
        builtins.replaceStrings
          [
            cachixSetup
            marker
            "nix build --no-link --print-out-paths"
            "\"$direnv\" allow ."
            "\"$direnv\" exec . pnpm install --frozen-lockfile"
          ]
          [
            ""
            (
              marker
              + "          NIX_CACHE_PROVIDER: namespace\n"
              + "          NIX_CACHE_PUBLIC_KEY: \${{ vars.NIX_CACHE_PUBLIC_KEY }}\n"
              + "          NIX_CACHE_PRIVATE_KEY: \${{ secrets.NIX_CACHE_PRIVATE_KEY }}\n"
            )
            "env -u NIX_CACHE_PRIVATE_KEY nix build --no-link --print-out-paths"
            "env -u NIX_CACHE_PRIVATE_KEY \"$direnv\" allow ."
            "env -u NIX_CACHE_PRIVATE_KEY \"$direnv\" exec . pnpm install --frozen-lockfile"
          ]
          source
      );
  hindsightJob =
    phase: source:
    if phase != "plan" && phase != "apply" then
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
  # A skipped main-only task is not a failed dispatch. Request the same prod
  # boundary (never nonprod); even a misconfigured environment fails before
  # checkout, credentials or any repository-controlled command.
  rejectProdRef =
    "\n"
    + indent 2 ''
      reject-ref:
        if: github.event_name == 'workflow_dispatch' && github.ref != 'refs/heads/main'
        environment: prod
        permissions: {}
        runs-on: namespace-profile-factory-4x8;tailscale.spec=quantile
        steps:
          - name: Refuse non-main dispatch
            run: exit 1
    '';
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
      selectedHeader
      + "\njobs:\n"
      + lib.concatStringsSep "\n" (
        map (
          layer:
          let
            phase = lib.removeSuffix ".yaml" name;
          in
          withCollector (hindsightJob phase (cacheJob jobs.${layer}))
        ) layers
      )
      + rejectProdRef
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
      description = "Ordinary CI trust context. Internal repositories explicitly opt into the nonprod environment; platform admission and runner isolation are separate requirements.";
    };
    codeQuality.configFile = lib.mkOption {
      type = lib.types.path;
      default = builtins.toFile "github-code-quality.yaml" (
        withCollector (builtins.readFile ../../../etc/github/workflows/github-code-quality.yaml)
        + rejectProdRef
      );
      description = "Scheduled workflow for synchronizing open Standard findings to one issue.";
    };
    nixCache = lib.mkOption {
      type = lib.types.enum [
        "cachix"
        "namespace"
      ];
      default = "cachix";
      description = "Remote cache for protected Build/Plan/Apply jobs only.";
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
      default = builtins.toFile "check.yaml" (ordinaryWorkflow "check");
      description = "Check workflow.";
    };
    test.configFile = lib.mkOption {
      type = lib.types.path;
      default = builtins.toFile "test.yaml" (ordinaryWorkflow "test");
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
