import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { parse as parseWorkflow } from "yaml";

const root = resolve(fileURLToPath(new URL("../../../", import.meta.url)));
function workflow(path: string) {
  return parseWorkflow(readFileSync(path, "utf8"));
}

function expectProtected(job: { if: string; environment?: string }) {
  expect(job.if).toContain("github.event_name == 'workflow_dispatch'");
  expect(job.if).toContain("github.ref == 'refs/heads/main'");
  // npm approval, not a GitHub environment, gates what Build stages.
  expect(job.environment).toBeUndefined();
}

function namespaceWorkflows(
  context: "public" | "internal",
  nixCache: "cachix" | "namespace" = "namespace",
): Record<string, string> {
  return JSON.parse(
    execFileSync(
      "nix",
      [
        "eval",
        "--impure",
        "--json",
        "--option",
        "allow-import-from-derivation",
        "false",
        "--expr",
        `let
      flake = builtins.getFlake ${JSON.stringify(`git+file://${root}`)};
      pkgs = import flake.inputs.nixpkgs { system = "aarch64-linux"; };
      workflows = (pkgs.lib.evalModules {
        specialArgs = { inherit pkgs; };
        modules = [
          ${root}/nix/github/workflows
          ${root}/nix/nixcache
          { quantile-co.factory.nixcache = {
              publicKey = "fixture-cache:public";
              tenant = "tenant_fixture";
              signingSecret = "sec_fixture";
          }; }
          { quantile-co.factory.github.workflows = {
              context = "${context}";
              nixCache = "${nixCache}";
              turboCache = "namespace";
              goCaches = true;
          }; }
        ];
      }).config.quantile-co.factory.github.workflows;
    in builtins.mapAttrs (name: _: builtins.readFile workflows.\${name}.configFile) {
      check = null; test = null; build = null; github = null;
    }`,
      ],
      { encoding: "utf8" },
    ),
  );
}

// Every runner job reads and writes the Namespace Nix cache; the only signing
// capability is the job's own OIDC token, which forks never get.
function expectCacheTask(step: { env?: Record<string, string> }) {
  expect(step.env).toMatchObject({
    NIX_CACHE_PROVIDER: "namespace",
    NIX_CACHE_PUBLIC_KEY: "fixture-cache:public",
    NIX_CACHE_TENANT: "tenant_fixture",
    NIX_CACHE_SIGNING_SECRET: "sec_fixture",
  });
}

// Only Sign can mint an OIDC token. It runs after All on main, on a raw
// runner without the cache volume, and runs only pinned tools: no checkout,
// no install and no repository scripts.
function expectSign(data: {
  jobs: Record<
    string,
    {
      needs?: string;
      if?: string;
      environment?: unknown;
      concurrency?: unknown;
      outputs?: Record<string, string>;
      "runs-on": string;
      permissions?: Record<string, string>;
      steps: Array<{
        uses?: string;
        run?: string;
        env?: Record<string, string>;
      }>;
    }
  >;
}) {
  const { all, sign } = data.jobs;
  expect(Object.keys(data.jobs)).toEqual(["all", "sign"]);
  expect(all.permissions).toBeUndefined();
  expect(sign.needs).toBe("all");
  expect(sign.if).toBe("github.ref == 'refs/heads/main'");
  expect(sign.environment).toEqual({ name: "main", deployment: false });
  expect(sign["runs-on"]).toBe("nscloud-ubuntu-24.04-amd64-2x4");
  expect(sign.permissions).toEqual({ contents: "read", "id-token": "write" });
  expect(JSON.stringify(sign.steps)).not.toMatch(
    /actions\/checkout|nscloud-cache-action|pnpm |direnv|install-nix-action/,
  );
  expect(sign.steps.some((step) => step.uses !== undefined)).toBe(false);
  expect(sign.steps[0].run).toContain("sha256sum --check --strict");
  // Sign runs the reviewed sign.ts and unsigned.ts, inlined verbatim.
  const source = (name: string) =>
    readFileSync(join(root, "packages/namespace/src", name), "utf8");
  expect(sign.steps[1].run).toContain(
    `<<'UNSIGNED'\n${source("unsigned.ts")}UNSIGNED\n`,
  );
  expect(sign.steps[1].run).toContain(`<<'SIGN'\n${source("sign.ts")}SIGN\n`);
  // Sign trusts only the archive whose SHA-256 All passed it, and every Sign
  // in the repository runs one at a time.
  expect(sign.steps[1].env?.ARCHIVE_SHA256).toBe(
    `\${{ needs.all.outputs.archive }}`,
  );
  expect(all.outputs).toEqual({
    archive: `\${{ steps.task.outputs.archive }}`,
  });
  expect(sign.concurrency).toEqual({
    group: "main",
    "cancel-in-progress": false,
  });
}

it("keeps public Check and Test free of secrets, with an environment only on Sign, while they use the Nix cache", () => {
  const files = namespaceWorkflows("public");
  const temporary = mkdtempSync(join(tmpdir(), "factory-public-workflow-"));
  try {
    for (const name of ["check", "test"]) {
      const path = join(temporary, `${name}.yaml`);
      writeFileSync(path, files[name]);
      const data = workflow(path);
      expect(data.permissions).toEqual({ contents: "read" });
      expect(data.jobs.all.environment).toBeUndefined();
      expectSign(data);
      const steps = data.jobs.all.steps;
      expect(steps[0].with["persist-credentials"]).toBe(false);
      expect(files[name]).not.toMatch(
        /secrets\.|nscloud-cache-action|NIX_CACHE_PRIVATE_KEY|^\s+TURBO_(?!TEAM: main$)|pull_request/,
      );
      const task = steps.at(-1);
      expect(task.id).toBe("task");
      expectCacheTask(task);
      expect(task.run).toContain(`pnpm run github:${name}\n`);
      if (name === "check") {
        expect(data.name).toBe("Check");
        expect(data.jobs.all.name).toBe("All");
        expect(data.jobs.all.if).toBeUndefined();
        expect(Object.keys(data.on).sort()).toEqual([
          "push",
          "workflow_dispatch",
        ]);
        expect(data.on.push).toBeNull();
      }
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("gives internal checks and tests read-only Turbo and every task the Nix cache without stored signing secrets", () => {
  const temporary = mkdtempSync(join(tmpdir(), "factory-namespace-workflow-"));
  try {
    const files = namespaceWorkflows("internal");
    for (const [name, source] of Object.entries(files)) {
      const path = join(temporary, `${name}.yaml`);
      writeFileSync(path, source);
      const data = workflow(path);
      const ordinary = name === "check" || name === "test";
      for (const job of Object.values<{
        environment: string;
        permissions?: Record<string, string>;
        if: string;
        steps: Array<{
          name: string;
          with?: { path?: string };
          if?: string;
          env?: Record<string, string>;
          run?: string;
        }>;
      }>(data.jobs)) {
        if (job === data.jobs.sign) {
          expectSign(data);
          continue;
        }
        const paths = job.steps.flatMap(
          (step) => step.with?.path?.split("\n") ?? [],
        );
        if (name !== "github")
          expect(paths).toContain("/home/runner/.cache/pnpm-store");
        for (const path of [
          "/home/runner/go/pkg/mod",
          "/home/runner/.cache/go-build",
        ])
          expect(paths.includes(path)).toBe(ordinary);
        const permissions = job.permissions ?? data.permissions;
        expect(permissions).toEqual(
          name === "github"
            ? { contents: "read", "code-quality": "read", issues: "write" }
            : name === "build"
              ? { contents: "read", "id-token": "write" }
              : { contents: "read" },
        );
        const tasks = job.steps.filter(
          (step) => step.env?.NIX_CACHE_PROVIDER === "namespace",
        );
        // Runners need no job hook, tailnet enrollment or telemetry settings.
        expect(job.steps[0].name).toBe("Check out repository");
        expect(source).not.toMatch(
          /\/opt\/factory-github|tailscale\.spec|OTEL_/,
        );
        expect(job.environment).toBeUndefined();
        expect(source).not.toContain("NIX_CACHE_PRIVATE_KEY");
        expect(source).not.toMatch(/^\s+TURBO_(?!TEAM: main$)/m);
        if (name === "github") {
          expect(tasks).toHaveLength(0);
          continue;
        }
        expect(tasks).toHaveLength(1);
        expectCacheTask(tasks[0]);
        if (ordinary) {
          expect(job.if).toBe(
            name === "check"
              ? undefined
              : "github.event_name == 'workflow_dispatch' && github.ref_type == 'branch'",
          );
          continue;
        }
        expect(job.if).toContain("github.ref == 'refs/heads/main'");
        expect(source).toContain("cachix/cachix-action@");
      }
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

// Each Nix output goes to one cache: public repositories push to Cachix,
// private ones push to Namespace and only read Cachix.
it("publishes Nix outputs to Cachix or Namespace, never both", () => {
  const temporary = mkdtempSync(join(tmpdir(), "factory-nix-publisher-"));
  try {
    for (const nixCache of ["cachix", "namespace"] as const) {
      const files = namespaceWorkflows("public", nixCache);
      for (const name of ["check", "test", "build"]) {
        const path = join(temporary, `${nixCache}-${name}.yaml`);
        writeFileSync(path, files[name]);
        const data = workflow(path);
        expect(data.permissions["id-token"]).toBe(
          name === "build" ? "write" : undefined,
        );
        expect(files[name]).not.toMatch(/^\s+TURBO_(?!TEAM: main$)/m);
        if (name !== "build") {
          expectSign(data);
          expect(data.jobs.sign.steps[1].env).toMatchObject({
            NIX_CACHE_PROVIDER: nixCache,
          });
          // Only Sign reveals the Cachix writer token.
          expect(files[name]).not.toContain("cachix authtoken");
          delete data.jobs.sign;
        }
        for (const job of Object.values<{
          steps: Array<{
            uses?: string;
            with?: Record<string, string>;
            env?: Record<string, string>;
          }>;
        }>(data.jobs)) {
          const cachix = job.steps.find(
            (step) => step.uses?.startsWith("cachix/cachix-action@") === true,
          );
          expect(cachix?.with?.name).toBe(`\${{ github.repository_owner }}`);
          expect(cachix?.with?.authToken).toBe(
            nixCache === "cachix" && name === "build"
              ? `\${{ github.ref == 'refs/heads/main' && 'replaced-from-vault' || '' }}`
              : undefined,
          );
          const tasks = job.steps.filter(
            (step) => step.env?.NIX_CACHE_PROVIDER !== undefined,
          );
          expect(tasks).toHaveLength(1);
          if (nixCache === "namespace") expectCacheTask(tasks[0]);
          else
            expect(
              Object.keys(tasks[0].env ?? {}).filter((key) =>
                key.startsWith("NIX_CACHE_"),
              ),
            ).toEqual(["NIX_CACHE_PROVIDER", "NIX_CACHE_PUBLIC_KEY"]);
          // Build reads remote Turbo but leaves nothing unsigned until it
          // has Sign.
          expect(tasks[0].env?.QUANTILE_CACHE_UNSIGNED_DIR === undefined).toBe(
            name === "build",
          );
        }
      }
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("runs the Build task at the repository root and forwards failures", () => {
  const temporary = mkdtempSync(join(tmpdir(), "factory-workflow-task-"));
  try {
    const bin = join(temporary, "bin");
    mkdirSync(bin);
    const resultFile = join(temporary, "result.json");
    const executable = (name: string, code: string) => {
      const path = join(bin, name);
      writeFileSync(path, code);
      chmodSync(path, 0o755);
    };
    executable(
      "node",
      `#!${process.execPath}
const args = process.argv.slice(2);
const entry = args.indexOf("packages/factory/pack.ts");
if (entry !== -1) {
  require("node:fs").writeFileSync(process.env.TEST_WORKFLOW_RESULT, JSON.stringify({
    cwd: process.cwd(), args: args.slice(entry + 1), cache: process.env.TURBO_CACHE
  }));
  process.exit(Number(process.env.TEST_WORKFLOW_EXIT));
}
const result = require("node:child_process").spawnSync(process.execPath, args, { stdio: "inherit" });
process.exit(result.status ?? 1);
`,
    );
    executable(
      "nix",
      `#!/bin/sh\nprintf '%s\\n' ${JSON.stringify(temporary)}\n`,
    );
    executable(
      "direnv",
      '#!/bin/sh\nif [ "$1" = allow ]; then exit 0; fi\nshift 2\nexec "$@"\n',
    );
    const pnpm = execFileSync("bash", ["-c", "command -v pnpm"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    executable(
      "pnpm",
      `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === "install") {
  if (args.length !== 2 || args[1] !== "--frozen-lockfile") process.exit(81);
  process.exit(Number(process.env.TEST_INSTALL_EXIT));
}
const result = require("node:child_process").spawnSync(${JSON.stringify(pnpm)}, args, { stdio: "inherit" });
process.exit(result.status ?? 1);
`,
    );
    const step = workflow(
      join(root, "etc/github/workflows/build.yaml"),
    ).jobs.build.steps.at(-1);
    expect(step.env).toEqual({ TURBO_CACHE: "local:rw" });
    const execute = (code: number, installExit = 0) =>
      spawnSync("bash", ["-e", "-o", "pipefail", "-c", step.run], {
        cwd: root,
        encoding: "utf8",
        // Turbo gives tasks a socket stdin and drops SHLVL, which makes bash
        // read ~/.bashrc as a remote shell and replace the stubbed PATH.
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          TURBO_CACHE: step.env.TURBO_CACHE,
          TEST_WORKFLOW_RESULT: resultFile,
          TEST_WORKFLOW_EXIT: String(code),
          TEST_INSTALL_EXIT: String(installExit),
          pnpm_config_offline: "true",
        },
      });
    for (const code of [0, 23]) {
      const run = execute(code);
      expect(run.status, run.stderr + run.stdout).toBe(code);
      expect(JSON.parse(readFileSync(resultFile, "utf8"))).toEqual({
        cwd: root,
        cache: "local:rw",
        args: [],
      });
      rmSync(resultFile);
    }
    const failed = execute(0, 17);
    expect(failed.status, failed.stderr + failed.stdout).toBe(17);
    expect(existsSync(resultFile)).toBe(false);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

// A branch can plant anything on the volume. The check must keep only what a
// trusted key signed or what matches its content address, and drop the rest
// with everything that refers to it.
it("deletes unsigned and tampered Nix paths from the cache volume", () => {
  const steps = workflow(join(root, ".github/workflows/build.yaml")).jobs.build
    .steps;
  const names = steps.map((step: { name: string }) => step.name);
  expect(names.indexOf("Check the cache volume")).toBe(
    names.indexOf("Install Nix") - 1,
  );
  const step = steps[names.indexOf("Check the cache volume")];
  // Skip the download; the dev shell's nix stands in for the pinned one.
  const [download, check] = step.run.split('chmod +x "$nix"\n');
  expect(download).toContain("sha256sum --check --strict");
  const temporary = mkdtempSync(join(tmpdir(), "factory-volume-"));
  try {
    const volume = join(temporary, "volume");
    const nixBin = execFileSync("bash", ["-c", "command -v nix"], {
      encoding: "utf8",
    }).trim();
    const nix = (...args: string[]) =>
      execFileSync(nixBin, ["--store", `local?root=${volume}`, ...args], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        env: {
          ...process.env,
          NIX_CONFIG:
            "experimental-features = nix-command\nbuild-users-group =\nsandbox = false\nsubstituters =",
        },
      }).trim();
    const build = (name: string, text: string) =>
      nix(
        "build",
        "--no-link",
        "--print-out-paths",
        "--impure",
        "--expr",
        `derivation { name = "${name}"; system = builtins.currentSystem; builder = "/bin/sh"; args = [ "-c" "echo ${text} > $out" ]; }`,
      );
    const key = join(temporary, "key");
    writeFileSync(key, nix("key", "generate-secret", "--key-name", "main-1"));
    const publicKey = execFileSync(
      nixBin,
      ["key", "convert-secret-to-public"],
      { input: readFileSync(key), encoding: "utf8" },
    ).trim();
    const signed = build("signed", "kept");
    nix("store", "sign", "--key-file", key, signed);
    const planted = build("nix-2.35.6", "planted");
    // Signed, but it refers to the unsigned path, so it must go too.
    const dependent = build("uses-it", `\${builtins.storePath "${planted}"}`);
    nix("store", "sign", "--key-file", key, dependent);
    writeFileSync(join(temporary, "good.txt"), "good\n");
    const content = nix("store", "add-file", join(temporary, "good.txt"));
    writeFileSync(join(temporary, "bad.txt"), "bad\n");
    const tampered = nix("store", "add-file", join(temporary, "bad.txt"));
    chmodSync(join(volume, "nix/store"), 0o755);
    chmodSync(join(volume, tampered), 0o644);
    writeFileSync(join(volume, tampered), "evil\n");
    // Rewrite its database row to match, so only the content-address check
    // can tell: verify accepts an unsigned path that claims a content address.
    const nar = execFileSync(nixBin, [
      "nar",
      "dump-path",
      join(volume, tampered),
    ]);
    const db = new DatabaseSync(join(volume, "nix/var/nix/db/db.sqlite"));
    db.prepare(
      "update ValidPaths set hash = ?, narSize = ? where path = ?",
    ).run(
      `sha256:${createHash("sha256").update(nar).digest("hex")}`,
      nar.length,
      tampered,
    );
    db.close();
    // A copy of nix the database doesn't list, which the installer would
    // adopt, and a profile pointing at it.
    const untracked = "/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nix-2.35.6";
    mkdirSync(join(volume, untracked, "bin"), { recursive: true });
    const profile = join(volume, "nix/var/nix/profiles/default");
    mkdirSync(dirname(profile), { recursive: true });
    symlinkSync(untracked, profile);
    const run = spawnSync("bash", ["-e", "-o", "pipefail", "-c", check], {
      encoding: "utf8",
      env: {
        ...process.env,
        nix: nixBin,
        NIX_VOLUME_ROOT: volume,
        NIX_TRUSTED_PUBLIC_KEYS: publicKey,
      },
    });
    expect(run.status, run.stderr + run.stdout).toBe(0);
    expect(run.stdout).toContain("Nix store on the volume verified");
    for (const path of [signed, content])
      expect(existsSync(join(volume, path)), path).toBe(true);
    for (const path of [planted, dependent, tampered, untracked])
      expect(existsSync(join(volume, path)), path).toBe(false);
    expect(() => lstatSync(profile)).toThrow();
  } finally {
    spawnSync("chmod", ["-R", "u+w", temporary]);
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("keeps protected deployment gates and signed Nix substitutions", () => {
  for (const directory of [".github/workflows", "etc/github/workflows"]) {
    for (const name of ["check", "test", "build"]) {
      const path = join(root, directory, `${name}.yaml`);
      const data = workflow(path);
      if (name === "build") {
        expect(readFileSync(path, "utf8")).not.toMatch(
          /secrets\.|environment:/,
        );
        expect(data.concurrency["cancel-in-progress"]).toBe(false);
        expectProtected(data.jobs.build);
      }
      const job = data.jobs[name === "build" ? "build" : "all"];
      const installer = job.steps.find((step: { uses?: string }) =>
        step.uses?.startsWith("cachix/install-nix-action@"),
      );
      expect(
        installer.with.extra_nix_config
          .trim()
          .split("\n")
          .map((line: string) => line.trim())
          .filter((line: string) => /^require-sigs\s*=/.test(line)),
      ).toEqual(["require-sigs = true"]);
      // Only Build's main job configures the Cachix writer token; Check and
      // Test leave it to Sign.
      const steps = job.steps.map((step: { name: string }) => step.name);
      const cachix = steps.indexOf("Set up Cachix");
      if (name === "build") {
        expect(job.steps[cachix + 1].name).toBe(
          "Configure the Cachix writer token",
        );
        expect(job.steps[cachix + 1].if).toBe(
          "github.ref == 'refs/heads/main'",
        );
        expect(job.steps[cachix].with.authToken).toBe(
          `\${{ github.ref == 'refs/heads/main' && 'replaced-from-vault' || '' }}`,
        );
      } else {
        expect(steps).not.toContain("Configure the Cachix writer token");
        expect(job.steps[cachix].with.authToken).toBeUndefined();
        expect(data.permissions).toEqual({ contents: "read" });
      }
    }
  }
  // The template builds only; Factory adds the npm release and stage jobs.
  expect(
    Object.keys(workflow(join(root, "etc/github/workflows/build.yaml")).jobs),
  ).toEqual(["build"]);
});

it("stages Factory's npm package from released bytes with OIDC on a GitHub-hosted runner", () => {
  const data = workflow(join(root, ".github/workflows/build.yaml"));
  // Build's OIDC token reveals the Cachix writer token; npm rejects it
  // because Build runs on Namespace, not a GitHub-hosted runner.
  expect(data.permissions).toEqual({ contents: "read", "id-token": "write" });
  expect(data.on).toEqual({ workflow_dispatch: null });
  const { build, release, stage } = data.jobs;
  expect(Object.keys(data.jobs)).toEqual(["build", "release", "stage"]);
  // Build packs without registry credentials and passes on what it packed.
  expect(build.permissions).toBeUndefined();
  expect(build.steps.at(-1).with.path).toBe("dist/npm/");
  expect(release.needs).toBe("build");
  expect(release.permissions).toEqual({ checks: "read", contents: "write" });
  // npm trusts only GitHub-hosted runners, so only this job can stage.
  expect(stage.needs).toEqual(["build", "release"]);
  expect(stage.permissions).toEqual({ contents: "read", "id-token": "write" });
  for (const job of [release, stage]) {
    expect(job["runs-on"]).toBe("ubuntu-24.04");
    expect(job.if).toBeUndefined();
  }
  expect(stage.steps.at(-1).run).toBe(
    'node packages/factory/stage.ts "$SHA256"',
  );
});
