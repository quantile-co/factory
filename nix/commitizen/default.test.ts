import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, expect, it } from "vitest";

let cz = "";

beforeAll(() => {
  const root = new URL("../../", import.meta.url);
  const expression = `let f = builtins.getFlake ${JSON.stringify(`git+${root.href}`)};
    pkgs = f.inputs.nixpkgs.legacyPackages.\${builtins.currentSystem};
    cfg = pkgs.lib.evalModules { modules = [ f.nixModules.commitizen ]; specialArgs = { inherit pkgs; }; };
    in cfg.config.quantile-co.factory.commitizen.package`;
  const built = spawnSync(
    "nix",
    [
      "build",
      "--no-link",
      "--print-out-paths",
      "--impure",
      "--expr",
      expression,
    ],
    { encoding: "utf8", timeout: 280_000 },
  );
  if (built.status !== 0) throw new Error(built.stderr);
  cz = join(built.stdout.trim(), "bin/cz");
}, 300_000);

interface Result {
  readonly status: number | null;
  readonly output: string;
}

interface Repository {
  readonly git: (...args: readonly string[]) => string;
  readonly commit: (subject: string) => void;
  readonly bump: (...args: readonly string[]) => Result;
  readonly read: (path: string) => string;
}

/** A repository with one package at 1.2.0, on which `work` runs. */
function withRepository(
  work: (repository: Readonly<Repository>) => void,
): void {
  const home = mkdtempSync(join(tmpdir(), "factory-commitizen-"));
  const root = join(home, "repository");
  const options = {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      HOME: home,
      PATH: process.env["PATH"] ?? "",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  } as const;
  const git = (...args: readonly string[]): string => {
    const result = spawnSync("git", args, options);
    expect(result.status, result.stderr).toBe(0);
    return result.stdout;
  };
  try {
    mkdirSync(join(root, "packages/ts/example"), { recursive: true });
    git("init", "--quiet", "--initial-branch=main");
    writeFileSync(
      join(root, ".cz.toml"),
      `[tool.commitizen]
bump_message = "build(example): release $new_version"
major_version_zero = true
name = "cz_conventional_commits"
update_changelog_on_bump = true
version = "1.2.0"
version_files = ["packages/ts/*/package.json:^  \\"version\\""]
`,
    );
    writeFileSync(
      join(root, "packages/ts/example/package.json"),
      '{\n  "name": "example",\n  "version": "1.2.0"\n}\n',
    );
    git("add", "--all");
    git("commit", "--quiet", "--message", "feat: the first feature");
    work({
      git,
      commit: (subject) => {
        git("commit", "--quiet", "--allow-empty", "--message", subject);
      },
      bump: (...args) => {
        const result = spawnSync(cz, ["bump", "--yes", ...args], options);
        return {
          status: result.status,
          output: result.stdout + result.stderr,
        };
      },
      read: (path) => readFileSync(join(root, path), "utf8"),
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

it("bumps from the last release commit and creates no tag", () => {
  withRepository(({ git, commit, bump, read }) => {
    commit("feat: released before 1.2.0");
    commit("build(example): release 1.2.0");
    commit("fix: fixed after 1.2.0");

    const first = bump();
    expect(first.status, first.output).toBe(0);
    expect(first.output).not.toContain("tag to create");
    // Only the fix is new, so the bump is a patch even though a feature
    // sits before the release commit.
    expect(git("log", "-1", "--format=%s").trim()).toBe(
      "build(example): release 1.2.1",
    );
    expect(read(".cz.toml")).toContain('version = "1.2.1"');
    expect(read("packages/ts/example/package.json")).toContain(
      '"version": "1.2.1"',
    );
    // The first changelog covers the whole history, one section for each
    // release, split at the release commit.
    const [, newest, oldest] = read("CHANGELOG.md").split(/^## /mu);
    expect(newest).toMatch(/^1\.2\.1 /u);
    expect(newest).toContain("fixed after 1.2.0");
    expect(newest).not.toContain("released before 1.2.0");
    expect(oldest).toMatch(/^1\.2\.0 /u);
    expect(oldest).toContain("released before 1.2.0");
    expect(oldest).not.toContain("fixed after 1.2.0");
    expect(git("tag", "--list")).toBe("");
    expect(git("status", "--porcelain")).toBe("");

    // The release commit this bump made is where the next one starts.
    commit("feat: added after 1.2.1");
    const second = bump();
    expect(second.status, second.output).toBe(0);
    expect(git("log", "-1", "--format=%s").trim()).toBe(
      "build(example): release 1.3.0",
    );
    const next = read("CHANGELOG.md");
    expect(next.indexOf("## 1.3.0")).toBeLessThan(next.indexOf("## 1.2.1"));
    expect(next.match(/fixed after 1\.2\.0/gu)).toHaveLength(1);
    expect(git("tag", "--list")).toBe("");

    const third = bump();
    expect(third.status).not.toBe(0);
    expect(third.output).toContain("No new commits found");
  });
}, 120_000);

it("ignores Git tags, even one that names the current version", () => {
  withRepository(({ git, commit, bump }) => {
    commit("build(example): release 1.2.0");
    commit("fix: fixed after 1.2.0");
    // Upstream would start at this tag and find nothing to release.
    git("tag", "1.2.0");

    const result = bump();
    expect(result.status, result.output).toBe(0);
    expect(git("log", "-1", "--format=%s").trim()).toBe(
      "build(example): release 1.2.1",
    );
    expect(git("tag", "--list").trim()).toBe("1.2.0");
  });
}, 120_000);

it("releases every commit when the repository has no release commit yet", () => {
  withRepository(({ git, bump, read }) => {
    const result = bump();
    expect(result.status, result.output).toBe(0);
    expect(git("log", "-1", "--format=%s").trim()).toBe(
      "build(example): release 1.3.0",
    );
    expect(read("CHANGELOG.md")).toContain("the first feature");
    expect(git("tag", "--list")).toBe("");
  });
}, 120_000);
