import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("lets callers replace formatting for independently selected native config renderers", () => {
  const expression = `let
    f = builtins.getFlake ${JSON.stringify(`git+${new URL("../../", import.meta.url).href}`)};
    pkgs = f.inputs.nixpkgs.legacyPackages.\${builtins.currentSystem};
    render = name: select: let
      cfg = (pkgs.lib.evalModules {
        specialArgs = { inherit pkgs; };
        modules = [ f.nixModules.\${name} f.nixModules.oxfmt {
          quantile-co.factory.oxfmt.formatFile = filename: source:
            pkgs.writeText filename (builtins.toJSON {
              inherit filename;
              contents = builtins.fromJSON (builtins.readFile source);
            });
        } ];
      }).config.quantile-co.factory;
    in select cfg;
  in [
    (render "typescript" (cfg: cfg.typescript.withOverrides { compilerOptions.strict = false; }))
    (render "firebase" (cfg: cfg.firebase.withOverrides { hosting.public = "out"; }))
    (render "pnpm" (cfg: cfg.pnpm.packageJsonFile))
  ]`;
  const result = spawnSync(
    "nix",
    [
      "build",
      "--no-link",
      "--print-out-paths",
      "--impure",
      "--expr",
      expression,
    ],
    { encoding: "utf8", timeout: 120_000 },
  );
  if (result.error) throw result.error;
  expect(result.status, result.stderr).toBe(0);
  const rendered = Object.fromEntries(
    result.stdout
      .trim()
      .split("\n")
      .map((path) => {
        const file = JSON.parse(readFileSync(path, "utf8"));
        return [file.filename, file.contents];
      }),
  );
  expect(Object.keys(rendered).sort()).toEqual([
    "firebase.json",
    "package.json",
    "tsconfig.json",
  ]);
  expect(rendered["tsconfig.json"].compilerOptions.strict).toBe(false);
  expect(rendered["firebase.json"].hosting.public).toBe("out");
  expect(rendered["package.json"].packageManager).toMatch(/^pnpm@/);
}, 150_000);

it("enforces the default TypeScript rules without banning intentional assertions", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const work = mkdtempSync(join(tmpdir(), "factory-ox-effective-typescript-"));
  try {
    copyFileSync(join(root, ".oxlintrc.json"), join(work, ".oxlintrc.json"));
    mkdirSync(join(work, ".oxlint"));
    copyFileSync(
      join(root, ".oxlint/policy.mjs"),
      join(work, ".oxlint/policy.mjs"),
    );
    symlinkSync(join(root, "node_modules"), join(work, "node_modules"));
    writeFileSync(
      join(work, "tsconfig.json"),
      '{"compilerOptions":{"strict":true}}',
    );
    writeFileSync(
      join(work, "bad.ts"),
      `
      export const point = (({ x: 1 })) as { x: number };
      export const ids = [1] as number[];
      export function parse(s: string): string { return JSON.parse(s); }
      export function status(ok: boolean): string {
        if (ok) return "up";
        return "down";
      }
      export function label(kind: "a" | "b") {
        switch (kind) { case "a": return "A"; default: return "other"; }
      }
      export function limit(value: number | undefined) {
        if (value) return value;
        return 10;
      }
      export const retries: number = 3;
      export const angle = <{ y: number }>({ y: 2 });
      export enum Code { Ready = "ready" }
    `,
    );
    writeFileSync(
      join(work, "good.ts"),
      `
      export const point = { x: 1 } satisfies { x: number };
      export const ids = [1, 2] as const;
      export const tuple = <const>[1, 2];
      export const fallback = { x: 0 } as const;
      export function parse(s: string): unknown { return JSON.parse(s); }
      export function identity<T>(value: T) { return value; }
      export function limit(value: number | undefined) {
        return value === undefined ? 10 : value;
      }
      export function label(kind: "a" | "b") {
        switch (kind) { case "a": return "A"; case "b": return "B"; }
      }
    `,
    );
    writeFileSync(
      join(work, "fake.test.ts"),
      "export const fixture = {} as { missing: string };",
    );
    const result = spawnSync(
      join(root, "node_modules/.bin/oxlint"),
      ["--format=json", "bad.ts", "good.ts", "fake.test.ts"],
      { cwd: work, encoding: "utf8", timeout: 15_000 },
    );
    if (result.error) throw result.error;
    expect(result.status, result.stdout + result.stderr).toBe(1);
    const report = JSON.parse(result.stdout) as {
      diagnostics: { code: string; filename: string }[];
    };
    expect(new Set(report.diagnostics.map(({ filename }) => filename))).toEqual(
      new Set(["bad.ts"]),
    );
    const rules = report.diagnostics.map(({ code }) => code);
    expect(
      rules.filter((rule) => rule === "factory(no-literal-type-assertions)"),
    ).toHaveLength(3);
    expect(rules).toEqual(
      expect.arrayContaining([
        "typescript(no-unsafe-return)",
        "typescript(switch-exhaustiveness-check)",
        "typescript(strict-boolean-expressions)",
        "typescript(no-inferrable-types)",
        "factory(no-enum)",
      ]),
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

it("checks without writing and formats only selected source and JSON files", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const work = mkdtempSync(join(tmpdir(), "factory-oxfmt-check-fix-"));
  const source =
    'import {z} from "./z";\nimport {a} from "./a";\nexport const values=[z,a]\n';
  const manifest = '{"version":"1.0.0","name":"fixture"}\n';
  const jsonc = '// keep this comment\n{"count":1,"enabled":true,}\n';
  const untouched = "deliberately unformatted\n";
  const read = (name: string) => readFileSync(join(work, name), "utf8");
  const run = (mode: string, status: number) => {
    const result = spawnSync(
      join(root, "node_modules/.bin/oxfmt"),
      [mode, "."],
      { cwd: work, encoding: "utf8", timeout: 15_000 },
    );
    if (result.error) throw result.error;
    expect(result.status, result.stdout + result.stderr).toBe(status);
  };
  try {
    copyFileSync(
      join(root, "etc/oxfmt/default.json"),
      join(work, ".oxfmtrc.json"),
    );
    for (const [name, contents] of Object.entries({
      ".gitignore": "ignored.ts\n",
      "values.ts": source,
      "package.json": manifest,
      "settings.jsonc": jsonc,
      "ignored.ts": untouched,
      "README.md": untouched,
    }))
      writeFileSync(join(work, name), contents);
    run("--check", 1);
    expect(read("values.ts")).toBe(source);
    expect(read("package.json")).toBe(manifest);
    expect(read("settings.jsonc")).toBe(jsonc);
    run("--write", 0);
    expect(read("values.ts")).toBe(
      'import { a } from "./a";\nimport { z } from "./z";\nexport const values = [z, a];\n',
    );
    expect(Object.keys(JSON.parse(read("package.json")))).toEqual([
      "version",
      "name",
    ]);
    expect(read("settings.jsonc")).toBe(
      '// keep this comment\n{ "count": 1, "enabled": true }\n',
    );
    expect(read("ignored.ts")).toBe(untouched);
    expect(read("README.md")).toBe(untouched);
    run("--check", 0);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

it("formats a native file for consumer placement without changing its source or import base", () => {
  const work = mkdtempSync(join(tmpdir(), "factory-ox-format-"));
  try {
    const source = join(work, "template.cjs");
    const original = "module.exports=require('./value.cjs')\n";
    writeFileSync(source, original);
    const built = spawnSync(
      "nix",
      [
        "build",
        "--no-link",
        "--print-out-paths",
        "--impure",
        "--expr",
        `let
        f = builtins.getFlake ${JSON.stringify(`git+${new URL("../../", import.meta.url).href}`)};
        pkgs = f.inputs.nixpkgs.legacyPackages.\${builtins.currentSystem};
        cfg = (pkgs.lib.evalModules {
          modules = [ f.nixModules.oxfmt ]; specialArgs = { inherit pkgs; };
        }).config.quantile-co.factory.oxfmt;
      in cfg.formatFile "postcss.config.cjs" (builtins.path { path = ${JSON.stringify(source)}; name = "template.cjs"; })`,
      ],
      { encoding: "utf8", timeout: 120_000 },
    );
    if (built.error) throw built.error;
    expect(built.status, built.stderr).toBe(0);
    const formatted = built.stdout.trim();
    expect(formatted).toMatch(/^\/nix\/store\//);
    expect(readFileSync(source, "utf8")).toBe(original);
    const destination = join(work, "postcss.config.cjs");
    copyFileSync(formatted, destination);
    writeFileSync(
      join(work, "value.cjs"),
      "module.exports = { answer: 42 };\n",
    );
    const loaded = spawnSync(
      process.execPath,
      ["-p", "require(process.argv[1]).answer", destination],
      { encoding: "utf8", timeout: 10_000 },
    );
    expect(loaded.status, loaded.stderr).toBe(0);
    expect(loaded.stdout.trim()).toBe("42");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 150_000);
