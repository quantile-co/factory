// The rules that hold for every package.
//
// Two things are NOT decided here, because each package decides them for
// itself in its package.json:
//   "dependencies"  which other domains it may use
//   "exports"       which of its files other packages may import
// TypeScript and pnpm enforce those. This file adds what a single package
// cannot say about itself.
import type {
  IConfiguration,
  IRegularForbiddenRuleType,
} from "dependency-cruiser";

type From = IRegularForbiddenRuleType["from"];
type To = IRegularForbiddenRuleType["to"];

// --- Tiers: apps > vertical domains > horizontal domains ---
// A horizontal domain is a tool with no business words in it. Every other
// package is a vertical domain: one slice of the product. Adding a name here
// is a decision for a person.
const HORIZONTAL = "(artifacts|caches|config|github|runner|telemetry|utils)";
const HORIZONTAL_DOMAIN = `^packages/ts/${HORIZONTAL}/`;
const VERTICAL_DOMAIN = `^packages/ts/(?!${HORIZONTAL}/)[^/]+/`;

// --- Rings: imports point inward ---
//   1  types, utils                                     what things are
//   2  services                                         what the app does, and the interfaces it needs
//   3  adapters | components, hooks, stores, providers  the outside world: servers on one side, React on the other
//   4  pages, layouts, routes, routers, jobs, scripts, cli, amp, test
//                                                       entry points: they create adapters and pass them to services
// The folder is the ring. That is why the list of top-level folders is
// closed, while a domain may make any folders it likes below them.
const SRC = "^packages/ts/[^/]+/src/";
const ring = (folders: string): string => `${SRC}${folders}/`;
const RING_1 = [ring("(types|utils)"), "^packages/ts/utils/src/"];
const SERVICES = ring("services");
const ADAPTERS = ring("adapters");
const REACT = ring("(components|hooks|stores|providers)");
const ENTRY_POINTS = ring(
  "(pages|layouts|routes|routers|jobs|scripts|cli|amp|test)",
);
// A script is run by a person, through a task in package.json. It is not
// exported and not built into dist.
const SCRIPTS = ring("scripts");
// What tests share: code that helps tests and is not a test itself. It is
// exported and not built into dist.
const TEST_FOLDER = ring("test");
// A command of the factory command-line tool. It is exported and published,
// and runs on a developer's computer.
const CLI = [ring("cli"), "^apps/ts/cli/"];
// What only exists on Factory's servers: the factory app's settings.
const OUR_SERVERS = "^packages/ts/config/src/adapters/web-env\\.ts$";
const EMAILS = ring("components/emails");
// Workflows run Worker with no package manager.
const WORKER = "^apps/ts/worker/src/";

// Libraries that only compute: no network, no database, no framework.
const PURE_LIBS =
  "node_modules/(zod|decimal\\.js|date-fns|clsx|tailwind-merge)/";
const BROWSER_LIBS =
  "node_modules/(@tanstack/react-query|zustand|nuqs|react-hook-form)/";

// These start things, so they may use anything that is ready to use.
const STARTERS = ["^apps/ts/", "\\.config\\.ts$"];
// A *.bombadil.ts file holds rules for the UI walk, and a *.playwright.ts file
// a scripted path, next to the part of the app they are about. Both are test
// code.
const TESTS = ["\\.test\\.tsx?$", "\\.bombadil\\.ts$", "\\.playwright\\.ts$"];
// Next.js runs these in the browser, even though they live in an app.
const BROWSER_FILES_IN_WEB =
  "^apps/ts/web/src/.*/(global-)?error\\.tsx$|^apps/ts/web/src/instrumentation-client\\.ts$";

// Every source file has to be in one of these places. Adding a line means a
// new kind of file or folder, and a new kind of folder needs a ring: ask a
// person first.
const NEXT_FILES =
  "(page|layout|route|error|global-error|not-found|loading)\\.tsx?$";
const KINDS =
  "(types|services|adapters|components|hooks|stores|providers|utils|pages|layouts|routes|routers|jobs|scripts|cli|amp|test)";
const PLACES = [
  "^apps/ts/web/src/(proxy|instrumentation|instrumentation-client)\\.ts$",
  `^apps/ts/web/src/app/${NEXT_FILES}`,
  `^apps/ts/web/src/app/.+/${NEXT_FILES}`,
  "^apps/ts/web/src/app/globals\\.css$",
  "^apps/ts/worker/src/index\\.ts$",
  "^apps/ts/cli/src/(index|launcher)\\.ts$",
  "^apps/ts/amp/src/index\\.ts$",
  "^packages/ts/utils/src/[^/]+$",
  `${SRC}${KINDS}/.+$`,
];
const OUR_CODE = "^(apps|packages)/ts/[^/]+/src/";

/* oxlint-disable typescript/prefer-readonly-parameter-types -- Dependency Cruiser's rule types are mutable */
const forbid = (
  name: string,
  comment: string,
  from: From,
  to: To,
): IRegularForbiddenRuleType => ({
  name,
  comment,
  severity: "error",
  from,
  to,
});
/* oxlint-enable typescript/prefer-readonly-parameter-types */

export default {
  forbidden: [
    // --- Files ---
    ...(
      [
        [{ path: OUR_CODE, pathNot: PLACES }, {}],
        [{}, { path: OUR_CODE, pathNot: PLACES }],
        [{ orphan: true, path: OUR_CODE, pathNot: PLACES }, {}],
      ] satisfies [From, To][]
    ).map(([from, to], index) =>
      forbid(
        `no-new-kinds-of-folder-${index + 1}`,
        "The top-level folders of a domain are fixed, because each one is a ring. Put the file in one of them; below that, make any folders you like. A new kind needs a person to give it a ring.",
        from,
        to,
      ),
    ),
    forbid(
      "no-junk-drawers",
      "Name the file after its topic.",
      { path: "/(helper|helpers|misc|common|util|utils|lib|shared)\\.tsx?$" },
      {},
    ),
    forbid(
      "services-are-verbs",
      "Name a service after what it does, like evaluate.ts. Never project-service.ts.",
      {
        path: `${SERVICES}.*[-.](service|services|manager|handler|usecase|use-case)\\.tsx?$`,
      },
      {},
    ),
    forbid(
      "no-hidden-imports",
      "Import at the top of the file.",
      { path: OUR_CODE },
      { dynamic: true },
    ),

    // --- Tiers ---
    forbid(
      "horizontal-domains-never-import-vertical-ones",
      "A horizontal domain is a tool. It can't know a slice of the product, not even in a test.",
      { path: HORIZONTAL_DOMAIN },
      { path: VERTICAL_DOMAIN },
    ),
    forbid(
      "domains-never-import-apps",
      "A domain does not know who uses it.",
      { path: "^packages/ts/" },
      { path: "^apps/ts/" },
    ),
    forbid(
      "apps-never-import-each-other",
      "Move shared code to a domain under packages/ts/.",
      { path: "^apps/ts/([^/]+)/" },
      { path: "^apps/ts/", pathNot: "^apps/ts/$1/" },
    ),
    forbid(
      "only-tests-and-scripts-import-test",
      "A test folder holds what tests share: code that helps tests and is not a test itself. Only a test, a test's setup, a script or another test folder may import it.",
      {
        pathNot: [
          ...TESTS,
          TEST_FOLDER,
          SCRIPTS,
          "^apps/ts/[^/]+/tests/",
          "^vitest\\.[^/]+\\.ts$",
        ],
      },
      { path: TEST_FOLDER },
    ),
    forbid(
      "apps-mount-entry-points",
      "An app holds no logic. From a vertical domain it imports only entry points: pages, layouts, routes, routers, jobs, commands and Amp plugins.",
      { path: "^apps/ts/" },
      { path: `${VERTICAL_DOMAIN}src/(types|services|utils)/` },
    ),
    forbid(
      "vertical-domains-keep-ring-3-private",
      "A vertical domain shares what it is (types), what it does (services) and its entry points. Its adapters and React code stay inside. Take the line out of its exports, and let the caller pass in its own adapter.",
      { path: "^(apps|packages)/ts/([^/]+)/" },
      {
        path: `${VERTICAL_DOMAIN}src/(adapters|components|hooks|stores|providers)/`,
        pathNot: "^$1/ts/$2/",
      },
    ),
    forbid(
      "packages-meet-at-their-exports",
      "Import another package by its name, like @quantile-co/factory-check/..., never with a path that walks into its folder.",
      { path: "^(apps|packages)/ts/([^/]+)/" },
      {
        path: "^(apps|packages)/ts/",
        pathNot: "^$1/ts/$2/",
        dependencyTypes: ["local"],
        // A package's name is also a path alias in tsconfig.paths.json.
        dependencyTypesNot: ["aliased"],
      },
    ),

    // --- Rings ---
    forbid(
      "ring-1-stays-pure",
      "types and utils import only each other and libraries that only compute.",
      { path: RING_1, pathNot: TESTS },
      { pathNot: [...RING_1, PURE_LIBS] },
    ),
    forbid(
      "ring-2-stays-pure",
      "services hold what the app does. They declare an interface for anything outside and get it passed in.",
      { path: SERVICES, pathNot: TESTS },
      { pathNot: [...RING_1, SERVICES, PURE_LIBS] },
    ),
    forbid(
      "only-entry-points-create-adapters",
      "Only entry points, other adapters and starters may import adapters. Everything else gets them passed in.",
      { pathNot: [ADAPTERS, ENTRY_POINTS, ...STARTERS, ...TESTS] },
      { path: ADAPTERS, dependencyTypesNot: ["type-only"] },
    ),
    forbid(
      "no-types-from-adapters",
      "Not even a type. A service or component that names an adapter is tied to its technology: use the interface in services instead.",
      { pathNot: [ADAPTERS, ENTRY_POINTS, ...STARTERS, ...TESTS] },
      { path: ADAPTERS },
    ),
    forbid(
      "adapters-point-inward",
      "adapters never import React folders or entry points. An entry point passes them what they need, for example an email template.",
      { path: ADAPTERS },
      // A test folder is left to its own rule,
      // only-tests-and-scripts-import-test: the test of an adapter may use one.
      { path: [REACT, ENTRY_POINTS], pathNot: TEST_FOLDER },
    ),
    forbid(
      "nothing-below-ring-4-imports-it",
      "An entry point is mounted by an app, or used by another entry point. Nothing below it may import one.",
      { path: "^packages/ts/", pathNot: [ENTRY_POINTS, ...STARTERS, ...TESTS] },
      { path: ENTRY_POINTS, dependencyTypesNot: ["type-only"] },
    ),
    forbid(
      "nothing-imports-a-script",
      "A script is started from a task in package.json. No code imports one.",
      {},
      { path: SCRIPTS },
    ),
    forbid(
      "react-borrows-types-only",
      "React code may import the type of a router, never the router itself.",
      { path: REACT },
      { path: ring("(routes|jobs|pages|layouts|amp)") },
    ),

    // --- Server and browser ---
    forbid(
      "pages-and-layouts-run-on-the-server",
      "A page or layout loads data and shows components. What reacts to the user is a component.",
      // A page or layout that really has to be a browser file goes in this
      // pathNot. Ask a person first.
      { path: ring("(pages|layouts)"), pathNot: [...TESTS] },
      { path: [ring("(hooks|stores)"), BROWSER_LIBS] },
    ),
    forbid(
      "server-entry-points-show-no-screens",
      "routes, routers, jobs, scripts, commands and Amp plugins show no screens. The only React they touch is an email template.",
      {
        path: ring("(routes|routers|jobs|scripts|cli|amp)"),
        pathNot: [...TESTS],
      },
      { path: REACT, pathNot: EMAILS, dependencyTypesNot: ["type-only"] },
    ),
    forbid(
      "email-templates-stay-plain",
      "A mail program runs no hooks and has no stylesheet. A template imports only other templates, types and utils.",
      { path: EMAILS },
      { path: [REACT, BROWSER_LIBS], pathNot: EMAILS },
    ),
    {
      name: "commands-run-on-a-developers-computer",
      comment:
        "The command-line tool is installed in other repositories. Nothing it loads, directly or through other files, may need the factory app's settings.",
      severity: "error",
      from: { path: CLI, pathNot: TESTS },
      to: { path: OUR_SERVERS, reachable: true },
    },
    {
      name: "worker-reaches-no-packages",
      comment:
        "Workflows run Worker with no package manager, and its jobs hold the workflow's OIDC token. No third-party code may reach it, directly or through the domains it mounts.",
      severity: "error",
      from: { path: WORKER, pathNot: TESTS },
      to: { path: "node_modules", reachable: true },
    },
    forbid(
      "error-pages-run-in-the-browser",
      "Next.js runs error.tsx, global-error.tsx and instrumentation-client.ts in the browser.",
      { path: BROWSER_FILES_IN_WEB },
      { path: [ADAPTERS, ring("(routes|routers|jobs)")] },
    ),

    // --- React folders: components > hooks > stores ---
    forbid(
      "hooks-sit-below-components",
      "hooks never import components or providers.",
      { path: ring("hooks"), pathNot: TESTS },
      { path: ring("(components|providers)") },
    ),
    forbid(
      "stores-stand-alone",
      "stores never import hooks, components or providers.",
      { path: ring("stores"), pathNot: TESTS },
      { path: ring("(components|hooks|providers)") },
    ),

    // --- Always ---
    forbid(
      "fakes-only-in-tests",
      "Fakes are the test version of an adapter.",
      { pathNot: [...TESTS, "/fakes/"] },
      { path: "/fakes/" },
    ),
    forbid(
      "adapter-tests-are-integration-tests",
      "An adapter is tested against the real thing it talks to. Name the file *.integration.test.ts: it then runs with pnpm test:integration and counts for the coverage of adapters.",
      {
        path: `${ADAPTERS}.*\\.test\\.tsx?$`,
        pathNot: "\\.integration\\.test\\.ts$",
      },
      {},
    ),
    {
      name: "unit-tests-never-load-the-database",
      comment:
        "A unit test checks logic with fakes and needs nothing running. This one loads the database client, itself or through what it imports. Pass in a fake, or name the file *.integration.test.ts or *.system.test.ts.",
      severity: "error",
      from: {
        path: "\\.test\\.tsx?$",
        pathNot: "\\.(integration|system|e2e)\\.test\\.ts$",
      },
      to: {
        path: "^packages/ts/database/src/adapters/client\\.ts$",
        reachable: true,
      },
    },
    forbid(
      "no-cycles",
      "Two files that need each other are one thing, or the shared part belongs in a third file.",
      {},
      { circular: true, viaOnly: { dependencyTypesNot: ["type-only"] } },
    ),
    forbid(
      "no-unresolved",
      "The import points at nothing, or at a file the other package does not export.",
      {},
      { couldNotResolve: true },
    ),
  ],
  options: {
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.base.json" },
    doNotFollow: { path: "node_modules" },
    // Only this repository's build output; a dependency's dist/ is its code.
    exclude: {
      path: [
        "(^|/)\\.next/",
        "^(apps|packages)/ts/[^/]+/dist/",
        "^apps/ts/web/next-env\\.d\\.ts$",
        "\\.rego$",
      ],
    },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default", "types"],
      extensions: [".ts", ".tsx", ".js", ".mjs", ".css", ".d.ts"],
    },
  },
} satisfies IConfiguration;
