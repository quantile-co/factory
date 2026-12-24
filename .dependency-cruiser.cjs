// Factory's module boundaries: apps import Shared, never each other, and
// Shared never imports an app. Worker's entry points, features/*/index.ts,
// connect adapters and steps; steps and adapters never import each other.
// Worker reaches no third-party package; every other app and Shared may
// take on dependencies.
const worker = "^apps/worker/src/";
const shared = "^packages/shared/src/";
const tests = "\\.test\\.ts$";
module.exports = {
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
    {
      name: "entry-points-are-not-imported",
      severity: "error",
      from: { pathNot: [tests, `${worker}main\\.ts$`] },
      to: { path: `${worker}features/[^/]+/index\\.ts$` },
    },
    {
      name: "steps-never-import-adapters",
      severity: "error",
      from: { path: `${worker}steps/`, pathNot: tests },
      to: { path: `${worker}adapters/` },
    },
    {
      name: "adapters-never-import-steps",
      severity: "error",
      from: { path: `${worker}adapters/`, pathNot: tests },
      to: { path: `${worker}steps/` },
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
      ],
    },
    tsPreCompilationDeps: true,
    // Web and Worker map #shared/* through their tsconfig paths, which
    // Next and Bun bundle; Web also maps @/*.
    tsConfig: { fileName: "apps/web/tsconfig.json" },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      // @ampcode/plugin ships only types.
      conditionNames: ["import", "types", "default"],
      extensions: [".ts", ".tsx", ".js", ".mjs", ".json"],
    },
  },
};
