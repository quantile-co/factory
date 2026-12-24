import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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
    const [shell, path] = login.stdout.split("\n");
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

it("nixcache reader gives orbs a read-only workspace-federated proxy and one Nix config block", () => {
  const temporary = mkdtempSync(join(tmpdir(), "factory-amp-nixcache-"));
  const bin = join(temporary, "bin");
  mkdirSync(bin);
  const log = join(temporary, "calls");
  const executable = (name: string, code: string) => {
    writeFileSync(
      join(bin, name),
      `#!${process.execPath}\nconst fs = require("node:fs");\nfs.appendFileSync(${JSON.stringify(log)}, ${JSON.stringify(name)} + " " + process.argv.slice(2).join(" ") + "\\n");\n${code}`,
    );
    chmodSync(join(bin, name), 0o755);
  };
  executable(
    "amp",
    `if (process.argv[3] === "id-token") process.stdout.write("fixture-jwt");`,
  );
  executable(
    "nsc",
    `
const dir = process.env.XDG_CONFIG_HOME + "/ns/keychain";
fs.mkdirSync(dir, { recursive: true });
if (process.argv[2] === "cache") {
  if (process.env.NSC_TOKEN_FILE !== dir + "/factory-nixcache.json") process.exit(9);
  process.stdout.write("TURBO_API=https://turbo.example\\nTURBO_TEAM=main\\nTURBO_TOKEN=nsct_fixture\\nTURBO_CACHE=local:rw,remote:r\\n");
} else {
  fs.writeFileSync(dir + "/factory-nixcache.json", JSON.stringify({ bearer_token: "exchanged" }));
}
`,
  );
  executable(
    "nixcache",
    `fs.appendFileSync(${JSON.stringify(log)}, "token " + fs.readFileSync(process.env.NSC_TOKEN_FILE, "utf8") + "\\n"); process.exit(3);`,
  );
  const root = resolve(fileURLToPath(new URL("../../", import.meta.url)));
  const script = join(temporary, "factory-amp-nixcache");
  writeFileSync(
    script,
    execFileSync(
      "nix",
      [
        "eval",
        "--impure",
        "--raw",
        "--expr",
        `let
    flake = builtins.getFlake ${JSON.stringify(`git+file://${root}`)};
    pkgs = import flake.inputs.nixpkgs { system = builtins.currentSystem; };
    fixture = { type = "derivation"; name = "fixture"; outPath = ${JSON.stringify(temporary)}; };
    cfg = (pkgs.lib.evalModules {
      specialArgs.pkgs = pkgs // { namespace-cli = fixture; };
      modules = [ ${root}/nix/nixcache ${root}/nix/amp {
        quantile-co.factory.nixcache = {
          workspace = "private-workspace";
          publicKey = "fixture-cache:public";
          package = fixture // { meta.mainProgram = "nixcache"; };
        };
      } ];
    }).config.quantile-co.factory;
  in cfg.amp.nixcache.package.text`,
      ],
      { encoding: "utf8" },
    ),
    { mode: 0o755 },
  );
  const conf = join(temporary, "nix", "nix.conf");
  const env = {
    ...process.env,
    AMP_ORB: "1",
    XDG_CONFIG_HOME: temporary,
    XDG_CACHE_HOME: temporary,
    PATH: `${bin}:${process.env.PATH}`,
  };
  const run = (command: string, overrides = {}, path = script) =>
    spawnSync(path, [command], {
      env: { ...env, ...overrides },
      encoding: "utf8",
      timeout: 15_000,
    });
  try {
    const keyless = join(temporary, "keyless");
    writeFileSync(
      keyless,
      readFileSync(script, "utf8").replace(
        "key=fixture-cache:public",
        "key=''",
      ),
      { mode: 0o755 },
    );
    expect(run("start", {}, keyless).status).toBe(0);
    const outside = run("start", { AMP_ORB: "" });
    expect(outside.status, outside.stderr).toBe(0);
    expect(existsSync(log)).toBe(false);
    expect(existsSync(conf)).toBe(false);

    mkdirSync(join(temporary, "nix"));
    writeFileSync(conf, "max-jobs = 4\n");
    for (const _ of [1, 2]) {
      const started = run("start");
      expect(started.status, started.stderr).toBe(0);
    }
    expect(readFileSync(conf, "utf8")).toBe(
      "max-jobs = 4\n# >>> factory nixcache\nextra-substituters = http://127.0.0.1:18765\nextra-trusted-public-keys = fixture-cache:public\n# <<< factory nixcache\n",
    );
    expect(readFileSync(log, "utf8")).toBe(
      `amp orb service start factory-amp-nixcache --port 18765 --command exec ${script} run\namp orb service restart factory-amp-nixcache\n`.repeat(
        2,
      ),
    );

    rmSync(log);
    // A crashed proxy exits so the service supervisor restarts it.
    expect(run("run").status).toBe(3);
    const [identity, exchange, turbo, proxy, token] = readFileSync(log, "utf8")
      .trimEnd()
      .split("\n");
    // The exchanged identity, not a stored token, issues a read-only Turbo
    // token. Turbo reads it from its global config with the cache URL and
    // team, since turbo.json names no cache.
    expect(turbo).toBe(
      "nsc cache turborepo setup --team main --read-only --token_duration 23h",
    );
    expect(
      JSON.parse(
        readFileSync(join(temporary, "turborepo", "config.json"), "utf8"),
      ),
    ).toEqual({
      apiUrl: "https://turbo.example",
      teamSlug: "main",
      token: "nsct_fixture",
    });
    expect(identity).toBe(
      "amp orb id-token --audience namespace-nixcache --subject-scope workspace --ttl-seconds 600",
    );
    expect(exchange).toBe(
      "nsc auth exchange-oidc-token --tenant_id tenant_0e7ev46jjuep2 --token fixture-jwt --duration 24h --keychain factory-nixcache",
    );
    expect(proxy).toBe(
      `nixcache -foreground -listen 127.0.0.1:18765 -cache_dir ${temporary}/nixcache/orb -cache-upstream=off`,
    );
    expect(token).toBe('token {"bearer_token":"exchanged"}');
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}, 30_000);
