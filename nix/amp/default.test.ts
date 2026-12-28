import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

// Runs a copied hook from <home>/repo/.agents with fixture tools first on PATH.
function hook(name: "setup" | "resume") {
  const home = mkdtempSync(join(tmpdir(), `factory-amp-${name}-`));
  const repo = join(home, "repo");
  mkdirSync(join(repo, ".agents"), { recursive: true });
  mkdirSync(join(home, "bin"));
  copyFileSync(
    new URL(`../../etc/amp/${name}`, import.meta.url),
    join(repo, ".agents", name),
  );
  const tool = (command: string, body: string) =>
    writeFileSync(join(home, "bin", command), `#!/bin/sh\n${body}\n`, {
      mode: 0o755,
    });
  const run = (env: NodeJS.ProcessEnv = {}) =>
    spawnSync("bash", [join(repo, ".agents", name)], {
      env: {
        HOME: home,
        PATH: `${join(home, "bin")}:${process.env.PATH}`,
        AMP_ORB: "1",
        ...env,
      },
      encoding: "utf8",
      timeout: 10_000,
    });
  return { home, repo, tool, run };
}

it.each(["setup", "resume"] as const)(
  "%s refuses to run outside an orb",
  (name) => {
    const { home, run } = hook(name);
    try {
      const result = run({ AMP_ORB: "0" });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("only for an Amp orb");
      expect(existsSync(join(home, ".local"))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);

it("setup installs, then syncs skills, stops on failure and retires the old plugin and synced skills", () => {
  for (const failure of ["install", "skills:sync", ""]) {
    const { home, repo, tool, run } = hook("setup");
    try {
      tool(
        "direnv",
        'case "$1" in allow) ;; exec) shift 2; exec "$@" ;; *) exit 91 ;; esac',
      );
      tool(
        "pnpm",
        `case "$*" in
  'install --frozen-lockfile') test "$FAIL" != install || exit 17; echo install >> "$HOME/order" ;;
  'run --if-present skills:sync') test "$FAIL" != skills:sync || exit 17; echo skills >> "$HOME/order" ;;
  *) exit 92 ;;
esac`,
      );
      const plugins = join(home, ".config/amp/plugins");
      mkdirSync(plugins, { recursive: true });
      writeFileSync(join(plugins, "quantile-co-factory-amp.js"), "old");
      writeFileSync(join(plugins, "unrelated.js"), "kept");
      const skills = join(repo, ".agents/skills");
      for (const skill of ["owned", "synced"]) {
        mkdirSync(join(skills, skill), { recursive: true });
        writeFileSync(join(skills, skill, "SKILL.md"), skill);
      }
      execFileSync("git", ["init", "--quiet"], { cwd: repo });
      execFileSync("git", ["add", ".agents/skills/owned"], { cwd: repo });
      const result = run({ FAIL: failure });
      expect(result.status, result.stdout + result.stderr).toBe(
        failure === "" ? 0 : 17,
      );
      const order = existsSync(join(home, "order"))
        ? readFileSync(join(home, "order"), "utf8")
        : "";
      expect(order).toBe(
        { install: "", "skills:sync": "install\n", "": "install\nskills\n" }[
          failure
        ],
      );
      expect(existsSync(join(skills, "synced"))).toBe(false);
      expect(readFileSync(join(skills, "owned/SKILL.md"), "utf8")).toBe(
        "owned",
      );
      expect(existsSync(join(plugins, "quantile-co-factory-amp.js"))).toBe(
        false,
      );
      expect(readFileSync(join(plugins, "unrelated.js"), "utf8")).toBe("kept");
      expect(
        readFileSync(
          join(home, ".local/share/factory-amp/logs/setup.log"),
          "utf8",
        ),
      ).toBe(result.stdout);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }
});

it("resume keeps exactly one dev-shell profile block that puts Amp's tools first", () => {
  const { home, repo, tool, run } = hook("resume");
  try {
    tool(
      "direnv",
      `case "$1" in
  allow) ;;
  export) echo "PATH=\\"/nix/shell/bin:$HOME/.amp/bin:\\$PATH\\"; export FIXTURE_SHELL=\\"$PWD\\"" ;;
  *) exit 91 ;;
esac`,
    );
    const profile = join(home, ".bash_profile");
    writeFileSync(profile, "export BEFORE=1\n");
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = run();
      expect(result.status, result.stdout + result.stderr).toBe(0);
    }
    const contents = readFileSync(profile, "utf8");
    expect(contents.startsWith("export BEFORE=1\n")).toBe(true);
    expect(contents.match(/^# >>> factory dev shell$/gm)).toHaveLength(1);
    const login = spawnSync(
      "bash",
      ["-c", `source "${profile}"; printf '%s\\n%s' "$FIXTURE_SHELL" "$PATH"`],
      {
        env: { HOME: home, PATH: `${join(home, "bin")}:/usr/bin:/bin` },
        encoding: "utf8",
      },
    );
    const [shell, path = ""] = login.stdout.split("\n");
    expect(shell).toBe(repo);
    const entries = path.split(":");
    expect(entries[0]).toBe(join(home, ".amp/bin"));
    expect(entries[1]).toBe("/nix/shell/bin");
    expect(
      entries.filter((entry) => entry === join(home, ".amp/bin")),
    ).toHaveLength(1);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
