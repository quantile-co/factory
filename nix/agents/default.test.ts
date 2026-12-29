import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

const root = new URL("../../", import.meta.url);
const read = (path: string): string =>
  readFileSync(new URL(path, root), "utf8");
// The part every repository shares starts at this heading.
const shared = (text: string): string =>
  text.slice(text.indexOf("\n## Commands\n"));

it("provides the AGENTS.md seed, and Factory's own repeats it from Commands on", () => {
  const expr = `let f = builtins.getFlake ${JSON.stringify(`git+${root.href}`)};
    pkgs = import f.inputs.nixpkgs { system = builtins.currentSystem; };
    in builtins.readFile (pkgs.lib.evalModules {
      modules = [ f.nixModules.agents ];
    }).config.quantile-co.factory.agents.configFile`;
  const evaluated = spawnSync(
    "nix",
    ["eval", "--raw", "--impure", "--expr", expr],
    { encoding: "utf8", timeout: 300_000 },
  );
  expect(evaluated.status, evaluated.stderr).toBe(0);
  const seed = evaluated.stdout;
  expect(seed).toBe(read("etc/agents/AGENTS.md"));
  expect(shared(seed)).toContain("\n## Stop and ask\n");
  expect(shared(read("AGENTS.md"))).toBe(shared(seed));
});

it("names only tasks the seeded package.json has", () => {
  const { scripts } = JSON.parse(read("etc/pnpm/package.json")) as {
    scripts: Record<string, string>;
  };
  // A task is named in full (`pnpm run test:unit`) or, in a list after one,
  // by its name alone (`test:integration`).
  const named = [
    ...read("etc/agents/AGENTS.md").matchAll(
      /`(?:pnpm run )?((?:test|build|release)(?::[a-z]+)+|check|build|clean|bump)`/g,
    ),
  ].map(([, task]) => task ?? "");
  expect(named.length).toBeGreaterThan(10);
  expect(named.filter((task) => !(task in scripts))).toEqual([]);
});

it("links only to paths Factory has", () => {
  const links = [...read("AGENTS.md").matchAll(/\]\((?!https:)([^)]+)\)/g)].map(
    ([, path]) => path ?? "",
  );
  expect(links.length).toBeGreaterThan(15);
  expect(links.filter((path) => !existsSync(new URL(path, root)))).toEqual([]);
});
