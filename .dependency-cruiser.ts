// Factory's module boundaries: apps import Shared, never each other, and
// Shared never imports an app. Shared's server/ holds four standalone
// stores, runner, artifact, cache and registry, which features compose and
// only Worker's index.ts builds. Worker reaches no third-party package;
// every other app and Shared may take on dependencies.
import type { IConfiguration } from "dependency-cruiser";

const worker = "^apps/worker/src/";
const shared = "^packages/shared/src/";
const server = `${shared}server/`;
const tests = "\\.test\\.ts$";
export default {
  forbidden: [
    { name: "no-cycles", severity: "error", from: {}, to: { circular: true } },
    {
      name: "no-unresolvable",
      severity: "error",
      from: {},
      to: { couldNotResolve: true },
    },
    {
      name: "shared-never-imports-apps",
      severity: "error",
      from: { path: "^packages/shared/" },
      to: { path: "^apps/" },
    },
    {
      name: "apps-never-import-other-apps",
      severity: "error",
      from: { path: "^apps/([^/]+)/" },
      to: { path: "^apps/", pathNot: "^apps/$1/" },
    },
    // Worker's index.ts is the only file that dispatches to a feature.
    {
      name: "entry-points-are-not-imported",
      severity: "error",
      from: { pathNot: [tests, `${worker}index\\.ts$`] },
      to: { path: `${worker}features/[^/]+/index\\.ts$` },
    },
    // Workflows run Worker with no package manager, so no third-party code
    // may reach it, directly or through the Shared modules it imports.
    {
      name: "worker-reaches-no-packages",
      severity: "error",
      from: { path: worker, pathNot: tests },
      to: { path: "node_modules", reachable: true },
    },
    // Shared splits by imports: only server/ code takes Node infrastructure,
    // so code outside server/ never imports it, and one feature's server/
    // belongs to that feature alone.
    {
      name: "server-code-stays-in-server",
      severity: "error",
      from: { path: shared, pathNot: [tests, "/server/"] },
      to: { path: `${shared}.*/server/` },
    },
    {
      name: "features-keep-their-server-code",
      severity: "error",
      from: { path: `${shared}features/([^/]+)/` },
      to: {
        path: `${shared}features/[^/]+/server/`,
        pathNot: `${shared}features/$1/`,
      },
    },
    // Shared's features stay free of the stores; apps compose the two.
    {
      name: "features-never-import-stores",
      severity: "error",
      from: { path: `${shared}features/`, pathNot: tests },
      to: { path: server },
    },
    // Each store stands alone: it imports its own files and the runner's
    // vocabulary, never another store or the runner's implementation.
    {
      name: "stores-import-only-runner-types",
      severity: "error",
      from: { path: `${server}(artifact|cache|registry)/`, pathNot: tests },
      to: {
        path: server,
        pathNot: [`${server}$1/`, `${server}runner/types\\.ts$`],
      },
    },
    {
      name: "runner-imports-nothing-in-shared",
      severity: "error",
      from: { path: `${server}runner/`, pathNot: tests },
      to: { path: shared, pathNot: `${server}runner/` },
    },
    // Each job picks its platforms at runtime, so only Worker's index.ts
    // constructs a store; features take the ones it built.
    {
      name: "only-the-dispatcher-builds-stores",
      severity: "error",
      from: { path: `${worker}features/`, pathNot: tests },
      to: {
        path: `${server}[^/]+/(namespace|cachix|npm|vcr|ghcr|skopeo)\\.ts$`,
      },
    },
    // Web's route files are its entry points: features never import them.
    {
      name: "web-features-never-import-routes",
      severity: "error",
      from: { path: "^apps/web/src/features/" },
      to: { path: "^apps/web/src/app/" },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    // Only this repository's build output; a package's dist/ is its code.
    exclude: {
      path: [
        "^(apps|packages)/[^/]+/(dist|\\.next)/",
        "^apps/web/next-env\\.d\\.ts$",
        "\\.rego$",
      ],
    },
    tsPreCompilationDeps: true,
    // Web maps @/* through its tsconfig paths.
    tsConfig: { fileName: "apps/web/tsconfig.json" },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      // @ampcode/plugin ships only types.
      conditionNames: ["import", "types", "default"],
      extensions: [".ts", ".tsx", ".js", ".mjs", ".json"],
    },
  },
} satisfies IConfiguration;
