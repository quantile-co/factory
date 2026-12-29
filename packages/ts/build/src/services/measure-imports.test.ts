import { expect, it } from "vitest";
import { measureImports } from "./measure-imports.ts";

const service = "packages/ts/shop/src/services/order.ts";
const type = "packages/ts/shop/src/types/order.ts";
const modules = [
  {
    source: type,
    dependents: [service],
    dependencies: [
      {
        module: "zod",
        resolved: "node_modules/zod/index.js",
        dependencyTypes: ["npm"],
      },
    ],
  },
  {
    source: service,
    dependents: [],
    dependencies: [
      {
        module: "../types/order.ts",
        resolved: type,
        dependencyTypes: ["local", "type-only"],
      },
      {
        module: "@scope/lib/deep",
        resolved: "node_modules/@scope/lib/deep.js",
        dependencyTypes: ["npm"],
      },
      {
        module: "@scope/lib",
        resolved: "node_modules/@scope/lib/index.js",
        dependencyTypes: ["npm"],
      },
    ],
  },
  { source: "node_modules/zod/index.js", dependents: [type], dependencies: [] },
];

it("counts who imports a file and what it imports", () => {
  expect(measureImports(modules)).toEqual([
    {
      path: type,
      import_dependents: 1,
      import_dependencies: 0,
      import_instability: 0,
      third_party_imports: 1,
      type_only_imports: 0,
    },
    {
      path: service,
      import_dependents: 0,
      import_dependencies: 1,
      import_instability: 100,
      third_party_imports: 1,
      type_only_imports: 1,
    },
  ]);
});

const dependency = (
  module: string,
  resolved: string,
  ...dependencyTypes: string[]
) => ({ module, resolved, dependencyTypes });

it("counts a library once however deep the import goes, and a scoped one by its first two parts", () => {
  const imports = [
    dependency("zod", "node_modules/zod/index.js", "npm"),
    dependency("zod/v4", "node_modules/zod/v4/index.js", "npm"),
    dependency(
      "@scope/one/deep/file",
      "node_modules/@scope/one/deep/file.js",
      "npm",
    ),
    dependency(
      "@scope/two",
      "node_modules/@scope/two/index.js",
      "aliased",
      "npm-dev",
    ),
    dependency("node:fs", "fs", "core"),
  ];

  const [numbers] = measureImports([
    { source: service, dependents: [], dependencies: imports },
  ]);

  // zod, @scope/one and @scope/two. Node's own modules are not libraries.
  expect(numbers?.third_party_imports).toBe(3);
});

it("works out instability from our own files only, and calls a file nobody touches stable", () => {
  const other = "packages/ts/shop/src/services/other.ts";
  const used = {
    source: service,
    dependents: [
      other,
      "packages/ts/shop/src/jobs/a.ts",
      "packages/ts/shop/src/jobs/b.ts",
    ],
    dependencies: [
      dependency("../types/order.ts", type, "local", "type-only"),
      dependency("zod", "node_modules/zod/index.js", "npm"),
    ],
  };
  const alone = { source: other, dependents: [], dependencies: [] };

  // One of our files out of four that touch it; the library does not count.
  expect(
    measureImports([used, alone]).map((file) => file.import_instability),
  ).toEqual([25, 0]);
});

it("counts only the imports that bring in nothing but a type", () => {
  const imports = [
    dependency("../types/order.ts", type, "local", "type-only"),
    dependency("./other.ts", "packages/ts/shop/src/services/other.ts", "local"),
  ];

  expect(
    measureImports([
      { source: service, dependents: [], dependencies: imports },
    ])[0],
  ).toMatchObject({ import_dependencies: 2, type_only_imports: 1 });
});

it("leaves out a file that only has our folder names somewhere in its path", () => {
  const elsewhere = {
    source: "vendor/packages/ts/shop/src/a.ts",
    dependents: [],
    dependencies: [],
  };
  const installed = {
    source: "packages/ts/shop/node_modules/zod/index.js",
    dependents: [],
    dependencies: [],
  };

  expect(measureImports([elsewhere, installed])).toEqual([]);
});
