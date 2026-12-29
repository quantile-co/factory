import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const factory = fileURLToPath(new URL("../../", import.meta.url));

// A repository on its first day: one service in each language, each with a
// unit test, and no adapter or entry point yet.
const day1: Readonly<Record<string, string>> = {
  "package.json": JSON.stringify({
    name: "acme",
    private: true,
    type: "module",
  }),
  "packages/ts/shop/package.json": JSON.stringify({
    name: "@acme/shop",
    type: "module",
  }),
  "packages/ts/shop/src/services/add.ts": `export function add(a: number, b: number): number {
  return a + b;
}
`,
  "packages/ts/shop/src/services/add.test.ts": `import { expect, it } from "vitest";
import { add } from "./add.ts";

it("adds", () => {
  expect(add(1, 2)).toBe(3);
});
`,
  "packages/py/shop/pyproject.toml": `[project]
name = "acme-shop"
version = "0.0.0"
requires-python = ">=3.12"
dependencies = []

[build-system]
requires = ["uv_build>=0.11,<1"]
build-backend = "uv_build"
`,
  "packages/py/shop/src/acme_shop/__init__.py": "",
  "packages/py/shop/src/acme_shop/services/__init__.py": "",
  "packages/py/shop/src/acme_shop/services/add.py": `def add(a: int, b: int) -> int:
    return a + b
`,
  "packages/py/shop/tests/unit/services/test_add.py": `from acme_shop.services.add import add


def test_add() -> None:
    assert add(1, 2) == 3
`,
};

const sandboxes =
  spawnSync("bwrap", ["--ro-bind", "/", "/", "true"]).status === 0;

const double = `export function double(value: number): number {
  return value > 0 ? value * 2 : 0;
}
`;

it("passes a new repository that has only unit tests, and holds each kind's gate once the kind has code", () => {
  const work = mkdtempSync(join(tmpdir(), "factory-test-seeds-"));
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(work, path)), { recursive: true });
    writeFileSync(join(work, path), text);
  };
  const tsx = import.meta.resolve("tsx");
  const test = (...args: readonly string[]) => {
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        tsx,
        join(factory, "apps/ts/cli/src/index.ts"),
        "test",
        ...args,
      ],
      {
        cwd: work,
        encoding: "utf8",
        env: {
          // CI's UV_LOCKED is left out: this repository has no lockfile.
          ...Object.fromEntries(
            Object.entries(process.env).filter(
              ([name]) => name !== "UV_LOCKED",
            ),
          ),
          TSX_TSCONFIG_PATH: join(factory, "apps/ts/cli/tsconfig.json"),
        },
        timeout: 300_000,
      },
    );
    if (result.error) throw result.error;
    return { status: result.status, output: result.stdout + result.stderr };
  };
  try {
    expect(spawnSync("git", ["init", "-q"], { cwd: work }).status).toBe(0);
    for (const [folder, names] of [
      [
        "vitest",
        [
          "vitest.config.ts",
          "vitest.integration.config.ts",
          "vitest.system.config.ts",
          "vitest.all.config.ts",
        ],
      ],
      [
        "stryker",
        [
          "stryker.config.json",
          "stryker.integration.config.json",
          "stryker.system.config.json",
          "stryker.all.config.json",
        ],
      ],
      ["python", ["pyproject.toml", "conftest.py"]],
      ["pnpm", ["pnpm-workspace.yaml"]],
    ] as const)
      for (const name of names)
        copyFileSync(join(factory, "etc", folder, name), join(work, name));
    // The seed's one dev dependency, from this checkout instead of PyPI.
    write(
      "pyproject.toml",
      `${readFileSync(join(work, "pyproject.toml"), "utf8")}
[tool.uv.sources]
factory-python = { path = ${JSON.stringify(join(factory, "packages/py/python"))} }
`,
    );
    // Factory's own dev dependencies, which are the ones the seed names.
    // Each is linked by itself, so nothing can change Factory's folder.
    // Vitest's scratch folder stays this repository's own.
    mkdirSync(join(work, "node_modules"));
    for (const name of readdirSync(join(factory, "node_modules")).filter(
      (entry) => entry !== ".vite-temp",
    ))
      symlinkSync(
        join(factory, "node_modules", name),
        join(work, "node_modules", name),
      );
    for (const [path, text] of Object.entries(day1)) write(path, text);

    // Every kind and its gate: the kinds with nothing in them pass.
    const first = test("--coverage");
    expect(first.status, first.output).toBe(0);
    expect(first.output).toContain("No test files found, exiting with code 0");
    expect(first.output).toContain(
      "factory test: integration: found no tests, which passes",
    );
    expect(first.output).toContain(
      "factory test: system: found no tests, which passes",
    );
    // Neither kind has Python code, so neither has a report to fail.
    expect(first.output).not.toContain("No data to report");
    expect(first.output).toContain("factory test: all (coverage report");

    const mutated = test("unit", "--mutation");
    expect(mutated.status, mutated.output).toBe(0);
    expect(mutated.output).toContain("Final mutation score of 100.00");
    const nothing = test("integration", "--mutation");
    expect(nothing.status, nothing.output).toBe(0);
    expect(nothing.output).toContain(
      "skipped: its config file names no file to change",
    );

    // An adapter with no integration test fails the kind's gates.
    write("packages/ts/shop/src/adapters/double.ts", double);
    const coverage = test("integration", "--coverage");
    expect(coverage.status, coverage.output).not.toBe(0);
    expect(coverage.output).toContain(
      'does not meet "packages/ts/*/src/adapters/**" threshold (40%)',
    );
    // That mutation run happens in a sandbox, which some runners forbid.
    if (sandboxes) {
      const mutation = test("integration", "--mutation");
      expect(mutation.status, mutation.output).not.toBe(0);
      expect(mutation.output).toContain("No tests were executed");
    }
    rmSync(join(work, "packages/ts/shop/src/adapters"), { recursive: true });
    write("packages/py/shop/src/acme_shop/_adapters/__init__.py", "");
    write(
      "packages/py/shop/src/acme_shop/_adapters/double.py",
      "def double(value: int) -> int:\n    return value * 2\n",
    );
    const python = test("integration", "--coverage");
    expect(python.status, python.output).not.toBe(0);
    expect(python.output).toContain(
      "Coverage failure: total of 0 is less than fail-under=40",
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 600_000);
