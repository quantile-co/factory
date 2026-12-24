// Factory's module boundaries: apps import Shared, never each other, and
// Shared never imports an app. Worker's entry points, features/*/index.ts,
// connect adapters and steps; steps and adapters never import each other.
// Each app bundles Shared and ships with no runtime dependencies, so it
// imports only Node, Shared and what its bundle takes in: Worker nothing,
// the CLI Commander, and Amp only @ampcode/plugin's types, which Amp provides.
const worker = "^apps/worker/src/";
const tests = "\\.test\\.ts$";
const packages = [
  "npm",
  "npm-dev",
  "npm-optional",
  "npm-peer",
  "npm-no-pkg",
  "npm-unknown",
];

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
      to: { dependencyTypes: packages },
    },
    {
      name: "cli-imports-only-commander",
      severity: "error",
      from: { path: "^apps/cli/src/", pathNot: tests },
      to: { dependencyTypes: packages, pathNot: "/node_modules/commander/" },
    },
    {
      name: "amp-imports-only-plugin-types",
      severity: "error",
      from: { path: "^apps/amp/src/", pathNot: tests },
      to: {
        dependencyTypes: packages,
        pathNot: "/node_modules/@ampcode/plugin/",
      },
    },
    {
      name: "amp-plugin-imports-are-types",
      severity: "error",
      from: { path: "^apps/amp/src/" },
      to: {
        path: "/node_modules/@ampcode/plugin/",
        dependencyTypesNot: ["type-only"],
      },
    },
    // Brand's generator runs only in development, with its libraries as
    // devDependencies; the rest of Shared ships inside each app.
    {
      name: "shared-imports-only-node",
      severity: "error",
      from: {
        path: "^packages/shared/src/",
        pathNot: [tests, "^packages/shared/src/features/brand/"],
      },
      to: { dependencyTypes: packages },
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
