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

const root = fileURLToPath(new URL("../../", import.meta.url));

it("enforces the default TypeScript rules without banning intentional assertions", () => {
  const work = mkdtempSync(join(tmpdir(), "factory-oxlint-"));
  try {
    copyFileSync(join(root, ".oxlintrc.json"), join(work, ".oxlintrc.json"));
    mkdirSync(join(work, ".oxlint"));
    copyFileSync(
      join(root, ".oxlint/plugin.ts"),
      join(work, ".oxlint/plugin.ts"),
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
      export function label(kind: "a" | "b") {
        switch (kind) { case "a": return "A"; default: return "other"; }
      }
      export function limit(value: number | undefined) {
        if (value) return value;
        return 10;
      }
      export const retries: number = 3;
      export enum Code { Ready = "ready" }
      export type Name = string | null;
      export interface Grid { [row: number]: string }
      export function read(text: string): { x: number } {
        return JSON.parse(text) as { x: number };
      }
      // oxlint-disable-next-line no-console
      console.log(Code.Ready);
    `,
    );
    writeFileSync(
      join(work, "good.ts"),
      `
      export const point = { x: 1 } satisfies { x: number };
      export const ids = [1, 2] as const;
      export const fallback = { x: 0 } as const;
      export function parse(s: string): unknown { return JSON.parse(s); }
      export function limit(value: number | undefined): number {
        return value ?? 10;
      }
      export function read(text: string): { x: number } {
        // The fixture only exercises the comment requirement.
        return JSON.parse(text) as { x: number };
      }
      export function label(kind: "a" | "b"): string {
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
      { cwd: work, encoding: "utf8", timeout: 30_000 },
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
      rules.filter((rule) => rule === "typescript(consistent-type-assertions)"),
    ).toHaveLength(2);
    expect(rules).toEqual(
      expect.arrayContaining([
        "factory(no-enum)",
        "factory(no-nullable-type-alias)",
        "factory(no-numeric-index-signature)",
        "factory(explain-type-assertions)",
        "factory(require-disable-reason)",
        "typescript(no-unsafe-return)",
        "typescript(switch-exhaustiveness-check)",
        "typescript(strict-boolean-expressions)",
        "typescript(no-inferrable-types)",
      ]),
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

it("checks without editing and safely fixes consumer files using the store-backed templates", () => {
  const work = mkdtempSync(join(tmpdir(), "factory-oxc-"));
  const env = {
    HOME: join(work, "home"),
    PATH: process.env.PATH,
    SSL_CERT_FILE: process.env.SSL_CERT_FILE,
    NIX_SSL_CERT_FILE: process.env.NIX_SSL_CERT_FILE,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    // Reuse the already-installed tools; this fixture must never reinstall shared dependencies.
    pnpm_config_verify_deps_before_run: "false",
  };
  const run = (command: string, args: string[], success = true) => {
    const result = spawnSync(command, args, {
      cwd: work,
      env,
      encoding: "utf8",
      timeout: 120_000,
    });
    if (result.error) throw result.error;
    if (success) expect(result.status, result.stdout + result.stderr).toBe(0);
    else {
      expect(result.status, result.stdout + result.stderr).not.toBe(0);
      return result.stdout + result.stderr;
    }
    return result.stdout.trim();
  };
  try {
    for (const dir of ["home", "nix", "src", ".oxlint", "etc/semgrep"]) {
      mkdirSync(join(work, dir), { recursive: true });
    }
    const templates = JSON.parse(
      run("nix", [
        "--extra-experimental-features",
        "nix-command flakes",
        "eval",
        "--json",
        "--impure",
        "--expr",
        `
        let
          factory = builtins.getFlake ${JSON.stringify(`git+${new URL("../../", import.meta.url).href}`)};
          pkgs = factory.inputs.nixpkgs.legacyPackages.\${builtins.currentSystem};
          cfg = (pkgs.lib.evalModules {
            modules = [ factory.nixModules.oxlint factory.nixModules.oxfmt ];
            specialArgs = { inherit pkgs; };
          }).config.quantile-co.factory;
        in {
          oxlint = "\${cfg.oxlint.configFile}";
          plugin = "\${cfg.oxlint.pluginFile}";
          oxfmt = "\${cfg.oxfmt.configFile}";
        }
      `,
      ]),
    ) as Record<"oxlint" | "plugin" | "oxfmt", string>;
    for (const path of Object.values(templates))
      expect(path).toMatch(/^\/nix\/store\//);
    symlinkSync(templates.oxlint, join(work, ".oxlintrc.json"));
    symlinkSync(templates.plugin, join(work, ".oxlint/plugin.ts"));
    symlinkSync(templates.oxfmt, join(work, ".oxfmtrc.json"));
    symlinkSync(join(root, "node_modules"), join(work, "node_modules"));
    for (const file of ["package.json", "tsconfig.json"]) {
      copyFileSync(join(root, file), join(work, file));
    }
    writeFileSync(join(work, ".gitignore"), "node_modules/\nignored.ts\n");
    run("git", ["init", "--quiet", "--initial-branch=main"]);
    mkdirSync(join(work, ".agents/skills/external"), { recursive: true });
    writeFileSync(
      join(work, ".agents/skills/external/example.ts"),
      "export const answer=42\n",
    );
    expect(
      run("pnpm", ["exec", "oxfmt", "--check", ".agents/skills"], false),
    ).toContain("Format issues found");
    const untouched = [
      "README.md",
      "src/README.md",
      "src/notes.yaml",
      "ignored.ts",
      "etc/semgrep/fixture.jsonc",
    ];
    for (const file of untouched)
      writeFileSync(join(work, file), "deliberately unformatted fixture\n");
    const selected = ["nix", "src", "package.json", "tsconfig.json"];
    const check = () => {
      run("pnpm", ["exec", "oxlint", ...selected]);
      run("pnpm", ["exec", "oxfmt", "--check", ...selected]);
    };
    const fix = () => {
      run("pnpm", ["exec", "oxlint", "--fix", ...selected]);
      run("pnpm", ["exec", "oxfmt", "--write", ...selected]);
    };
    const source = join(work, "nix", "probe.test.ts");
    const original = "export const answer=42\n";
    writeFileSync(source, original);
    expect(
      run("pnpm", ["exec", "oxfmt", "--check", ...selected], false),
    ).toContain("nix/probe.test.ts");
    expect(readFileSync(source, "utf8")).toBe(original);
    fix();
    const fixed = readFileSync(source, "utf8");
    expect(fixed).toBe("export const answer = 42;\n");
    check();
    fix();
    expect(readFileSync(source, "utf8")).toBe(fixed);
    for (const file of untouched) {
      expect(readFileSync(join(work, file), "utf8")).toBe(
        "deliberately unformatted fixture\n",
      );
    }
    // A formatted, type-correct lint violation must still fail the read-only command.
    writeFileSync(source, "export const answer: any = 42;\n");
    expect(run("pnpm", ["exec", "oxlint", ...selected], false)).toContain(
      "no-explicit-any",
    );
    expect(readFileSync(source, "utf8")).toBe(
      "export const answer: any = 42;\n",
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 150_000);
