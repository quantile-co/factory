// Factory's module boundaries: apps import Shared, never each other, and
// Shared never imports an app. Worker's entry points, features/*/index.ts,
// connect adapters and steps; steps and adapters never import each other,
// and Worker runs from pinned source, so it imports only Node and Shared.
const worker = "^apps/worker/src/";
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
    {
      name: "worker-imports-only-node-and-shared",
      severity: "error",
      from: { path: worker, pathNot: tests },
      to: {
        dependencyTypes: [
          "npm",
          "npm-dev",
          "npm-optional",
          "npm-peer",
          "npm-no-pkg",
          "npm-unknown",
        ],
      },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    exclude: { path: ["/dist/", "/\\.next/", "node_modules", "\\.d\\.ts$"] },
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
