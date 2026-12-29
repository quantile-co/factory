import { expect, it } from "vitest";
import { listPathAliases, writePathAliases } from "./list-path-aliases.ts";

const aliases = listPathAliases([
  { name: "@factory/traces", folder: "traces" },
  { name: "@factory/access", folder: "access" },
]);

it("gives each package one alias to its src folder, in order of name", () => {
  expect(Object.entries(aliases)).toEqual([
    ["@factory/access/*", ["./packages/ts/access/src/*"]],
    ["@factory/traces/*", ["./packages/ts/traces/src/*"]],
  ]);
});

it("writes the list as the paths of a tsconfig", () => {
  const written = writePathAliases(aliases);
  expect(written).toContain(
    '      "@factory/access/*": ["./packages/ts/access/src/*"],\n      "@factory/traces/*": ["./packages/ts/traces/src/*"]\n    }',
  );
  // The comment is JSON with comments, which a tsconfig may hold.
  const json = written.replaceAll(/^\s*\/\/.*\n/gm, "");
  expect(JSON.parse(json)).toEqual({ compilerOptions: { paths: aliases } });
});

it("writes an empty list for a repository without packages", () => {
  expect(writePathAliases(listPathAliases([]))).toContain('"paths": {}\n');
});

it("breaks an alias that does not fit on one line, the way the formatter does", () => {
  // The first line is 80 characters long, the second would be 81.
  const folder = "a".repeat(19);
  const long = listPathAliases([
    { name: `@org/${folder}`, folder },
    { name: `@org/${folder}b`, folder },
    { name: `@org/${folder}c`, folder },
  ]);

  expect(writePathAliases(long)).toContain(
    [
      `      "@org/${folder}/*": ["./packages/ts/${folder}/src/*"],`,
      `      "@org/${folder}b/*": [`,
      `        "./packages/ts/${folder}/src/*"`,
      "      ],",
      `      "@org/${folder}c/*": ["./packages/ts/${folder}/src/*"]`,
    ].join("\n"),
  );
});
