import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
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

it("formats JSONC as strict JSON, which downstream flakes read with builtins.fromJSON", () => {
  const result = spawnSync(
    fileURLToPath(new URL("../../node_modules/.bin/oxfmt", import.meta.url)),
    [
      `--config=${fileURLToPath(new URL("../../etc/oxfmt/default.json", import.meta.url))}`,
      "--stdin-filepath=.markdownlint-cli2.jsonc",
    ],
    {
      input: `{ "config": { "MD013": false, "MD033": { "allowed_elements": ["br", "div", "h1", "p", "em", "a"] } } }\n`,
      encoding: "utf8",
      timeout: 10_000,
    },
  );
  if (result.error) throw result.error;
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("\n    ");
  expect(JSON.parse(result.stdout).config.MD013).toBe(false);
});

it("formats a native file for consumer placement without changing its source or import base", () => {
  const work = mkdtempSync(join(tmpdir(), "factory-oxfmt-format-"));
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
