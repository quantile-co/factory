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
// Steps run a module of the pinned Factory source with a pinned Node, and
// first fetch that source and require its exact store path.
function expectStep(fetch: string, run: string, module: string, args = "") {
  const match = run.match(
    /^\/nix\/store\/[0-9a-z]{32}-nodejs(?:-slim)?-26[.0-9]*\/bin\/node (\/nix\/store\/[0-9a-z]{32}-source)\/packages\/github\/src\/([a-z]+\.ts)(.*)$/,
  );
  expect(match?.slice(2)).toEqual([module, args]);
  expect(fetch).toMatch(
    /builtins\.fetchTree \{ type = "tarball"; url = "https:\/\/github\.com\/quantile-co\/factory\/archive\/[0-9a-f]{40}\.tar\.gz"; narHash = "sha256-[A-Za-z0-9+/]{43}="; \}/,
  );
  expect(fetch).toContain(`)" = ${match?.[1]}\n`);
}
function workflow(path: string) {
  return parseWorkflow(readFileSync(path, "utf8"));
}

function expectProtected(job: { if: string; environment?: string }) {
  expect(job.if).toContain("github.event_name == 'workflow_dispatch'");
  expect(job.if).toContain("github.ref == 'refs/heads/main'");
  // Build runs repository code, so it stays out of the main environment.
  expect(job.environment).toBeUndefined();
}

function namespaceWorkflows(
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
              source = flake.inputs.factory;
              nixCache = "${nixCache}";
              goCaches = true;
              pythonCaches = true;
              build.vcr = { teamId = "team_fixture"; teamSlug = "acme"; project = "site"; };
          }; }
        ];
      }).config.quantile-co.factory.github.workflows;
    in builtins.mapAttrs (name: _: builtins.readFile workflows.\${name}.configFile) {
      check = null; test = null; build = null; github = null; renovate = null;
    }`,
      ],
      { encoding: "utf8" },
    ),
  );
}

// Every code job reads the Namespace Nix cache and leaves its writes to Sign,
// so it gets neither the tenant nor the signing key's Vault object.
function expectCacheTask(step: { env?: Record<string, string> }) {
  expect(
    Object.keys(step.env ?? {}).filter((key) =>
      key.startsWith("QUANTILE_FACTORY_"),
    ),
  ).toEqual([
    "QUANTILE_FACTORY_NIX_CACHE",
    "QUANTILE_FACTORY_PUBLIC_KEY",
    "QUANTILE_FACTORY_UNSIGNED_DIR",
  ]);
  expect(step.env).toMatchObject({
    QUANTILE_FACTORY_NIX_CACHE: "namespace",
    QUANTILE_FACTORY_PUBLIC_KEY: "fixture-cache:public",
  });
}

// Sign mints the only OIDC token besides Build's Push jobs. It runs after the
// code job on main, on a raw runner without the cache volume, and runs only
// pinned tools: no checkout, no install and no repository scripts.
function expectSign(
  data: {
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
  },
  code = "all",
) {
  const { [code]: all, sign } = data.jobs;
  // Only Build adds jobs after Sign: its Push jobs.
  const [first, second, ...rest] = Object.keys(data.jobs);
  expect([first, second]).toEqual([code, "sign"]);
  expect(
    rest.every((name) => code === "build" && name.startsWith("push-")),
  ).toBe(true);
  expect(all.permissions).toBeUndefined();
  expect(sign.needs).toBe(code);
  expect(sign.if).toBe("github.ref == 'refs/heads/main'");
  expect(sign.environment).toEqual({ name: "main", deployment: false });
  expect(sign["runs-on"]).toBe("nscloud-ubuntu-24.04-amd64-2x4");
  expect(sign.permissions).toEqual({ contents: "read", "id-token": "write" });
  expect(sign.steps.some((step) => step.uses !== undefined)).toBe(false);
  expect(sign.steps[0].run).toContain("sha256sum --check --strict");
  // Sign runs the pinned source's sign.ts and never checks out or runs
  // repository tools.
  expect(sign.steps).toHaveLength(2);
  expectStep(sign.steps[0].run ?? "", sign.steps[1].run ?? "", "sign.ts");
  // Sign trusts only the unsigned file whose SHA-256 All passed it, and
  // every Sign in the repository runs one at a time.
  expect(sign.steps[1].env?.QUANTILE_FACTORY_UNSIGNED_SHA256).toBe(
    `\${{ needs.${code}.outputs.unsigned }}`,
  );
  expect(all.outputs).toEqual({
    unsigned: `\${{ steps.task.outputs.unsigned }}`,
  });
  expect(sign.concurrency).toEqual({
    group: "main",
    "cancel-in-progress": false,
    queue: "max",
  });
}

// Push > VCR mounts no volume, runs only pinned tools and push.ts in the main
// environment, and pushes only what Sign handed over.
function expectPushVcr(job: {
  name?: string;
  needs?: string;
  if?: string;
  environment?: unknown;
  "runs-on"?: string;
  permissions?: Record<string, string>;
  steps: Array<{ uses?: string; run?: string; env?: Record<string, string> }>;
}) {
  expect(job.name).toBe("Push > VCR");
  expect(job.needs).toBe("sign");
  expect(job.if).toBe("github.ref == 'refs/heads/main'");
  expect(job.environment).toEqual({ name: "main", deployment: false });
  expect(job["runs-on"]).toBe("namespace-profile-factory-4x8");
  expect(job.permissions).toEqual({ contents: "read", "id-token": "write" });
  expect(job.steps.some((step) => step.uses !== undefined)).toBe(false);
  expect(job.steps[0].run).toContain("sha256sum --check --strict");
  expect(job.steps[1].env).toMatchObject({
    QUANTILE_FACTORY_PUSH_HASHES: `\${{ needs.sign.outputs.push }}`,
    QUANTILE_FACTORY_VERCEL_TEAM_ID: "team_fixture",
    QUANTILE_FACTORY_VERCEL_TEAM_SLUG: "acme",
    QUANTILE_FACTORY_VERCEL_PROJECT: "site",
  });
  expect(job.steps).toHaveLength(2);
  expectStep(job.steps[0].run ?? "", job.steps[1].run ?? "", "push.ts", " vcr");
}

it("keeps Check and Test free of secrets, with an environment only on Sign, while they use the Nix cache", () => {
  const files = namespaceWorkflows();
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
      expect(files[name]).not.toMatch(/secrets\.|^\s+TURBO_(?!TEAM: main$)/m);
      expect(Object.keys(data.on)).not.toContain("pull_request");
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

it("mounts the repository's volume in every code job on every branch, without stored signing secrets", () => {
  const temporary = mkdtempSync(join(tmpdir(), "factory-namespace-workflow-"));
  try {
    const files = namespaceWorkflows();
    for (const [name, source] of Object.entries(files)) {
      const path = join(temporary, `${name}.yaml`);
      writeFileSync(path, source);
      const data = workflow(path);
      const ordinary = name === "check" || name === "test";
      // Renovate runs dependency code with a token that can write main's
      // branches, so it never gets the main environment's secrets.
      if (name === "renovate") {
        expect(source).not.toMatch(/^\s*environment:/m);
        continue;
      }
      for (const [id, job] of Object.entries<{
        environment: string;
        "runs-on": string;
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
        if (id === "sign") {
          expectSign(data, name === "build" ? "build" : "all");
          continue;
        }
        if (id === "push-vcr") {
          expectPushVcr(job);
          continue;
        }
        // Both profiles share one volume per repository.
        expect(job["runs-on"]).toMatch(
          /^namespace-profile-factory-(4x8|8x16);overrides\.cache-tag=repo-\$\{\{ github\.repository_id \}\}$/,
        );
        const paths = job.steps.flatMap(
          (step) => step.with?.path?.split("\n") ?? [],
        );
        if (name !== "github")
          expect(paths).toContain("/home/runner/.cache/pnpm-store");
        for (const path of [
          "/home/runner/go/pkg/mod",
          "/home/runner/.cache/go-build",
          "/home/runner/.cache/uv",
        ])
          expect(paths.includes(path)).toBe(ordinary);
        // The volume check finds each cache by the variable its tool reads,
        // and uv copies into the venv rather than link to the cache.
        if (ordinary)
          expect(data.env).toMatchObject({
            GOCACHE: "/home/runner/.cache/go-build",
            GOMODCACHE: "/home/runner/go/pkg/mod",
            UV_CACHE_DIR: "/home/runner/.cache/uv",
            UV_LINK_MODE: "copy",
          });
        const permissions = job.permissions ?? data.permissions;
        expect(permissions).toEqual(
          name === "github"
            ? { contents: "read", "code-quality": "read", issues: "write" }
            : { contents: "read" },
        );
        const tasks = job.steps.filter(
          (step) => step.env?.QUANTILE_FACTORY_NIX_CACHE === "namespace",
        );
        // Runners need no job hook, tailnet enrollment or telemetry settings.
        expect(job.steps[0].name).toBe("Check out repository");
        expect(source).not.toMatch(
          /\/opt\/factory-github|tailscale\.spec|OTEL_/,
        );
        expect(job.environment).toBeUndefined();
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
        expectProtected(job);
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
      const files = namespaceWorkflows(nixCache);
      for (const name of ["check", "test", "build"]) {
        const path = join(temporary, `${nixCache}-${name}.yaml`);
        writeFileSync(path, files[name]);
        const data = workflow(path);
        expect(data.permissions["id-token"]).toBeUndefined();
        expect(files[name]).not.toMatch(/^\s+TURBO_(?!TEAM: main$)/m);
        expectSign(data, name === "build" ? "build" : "all");
        expect(data.jobs.sign.steps[1].env).toMatchObject({
          QUANTILE_FACTORY_NIX_CACHE: nixCache,
        });
        // Only Sign reveals the Cachix writer token.
        expect(files[name]).not.toContain("cachix authtoken");
        delete data.jobs.sign;
        if (name === "build") expectPushVcr(data.jobs["push-vcr"]);
        delete data.jobs["push-vcr"];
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
          expect(cachix?.with?.authToken).toBeUndefined();
          const tasks = job.steps.filter(
            (step) => step.env?.QUANTILE_FACTORY_NIX_CACHE !== undefined,
          );
          expect(tasks).toHaveLength(1);
          if (nixCache === "namespace") expectCacheTask(tasks[0]);
          else
            expect(
              Object.keys(tasks[0].env ?? {}).filter((key) =>
                key.startsWith("QUANTILE_FACTORY_"),
              ),
            ).toEqual([
              "QUANTILE_FACTORY_NIX_CACHE",
              "QUANTILE_FACTORY_PUBLIC_KEY",
              "QUANTILE_FACTORY_UNSIGNED_DIR",
            ]);
          expect(tasks[0].env?.QUANTILE_FACTORY_UNSIGNED_DIR).toBe(
            `\${{ github.ref == 'refs/heads/main' && format('{0}/unsigned', runner.temp) || '' }}`,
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
const entry = args.indexOf("packages/factory/src/bin/factory-github.ts");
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
        args: ["build", "--npm", "packages/factory"],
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
    names.indexOf("Install Nix") - 2,
  );
  // Then the pnpm, Turbo, Go and uv caches, with the pinned source's
  // cache.ts, before Nix or anything else reads them.
  const caches = steps[names.indexOf("Install Nix") - 1];
  expect(caches.name).toBe("Check the caches");
  expect(caches.uses).toBeUndefined();
  expectStep(caches.run, caches.run.trimEnd().split("\n").at(-1), "cache.ts");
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
    // Building in a diverted store needs kernel namespaces, which Namespace
    // runners lack, so write each path and register it by hand.
    const add = (
      hash: string,
      name: string,
      text: string,
      ...references: string[]
    ) => {
      const path = `/nix/store/${hash}-${name}`;
      mkdirSync(join(volume, "nix/store"), { recursive: true });
      writeFileSync(join(volume, path), text);
      const nar = execFileSync(nixBin, [
        "--extra-experimental-features",
        "nix-command",
        "nar",
        "pack",
        join(volume, path),
      ]);
      const sha256 = createHash("sha256").update(nar).digest("hex");
      execFileSync(
        join(dirname(nixBin), "nix-store"),
        [
          "--store",
          `local?root=${volume}`,
          "--register-validity",
          "--hash-given",
        ],
        {
          input: [
            path,
            `sha256:${sha256}`,
            nar.length,
            "",
            references.length,
            ...references,
            "",
          ].join("\n"),
          stdio: ["pipe", "ignore", "inherit"],
          env: { ...process.env, NIX_CONFIG: "build-users-group =" },
        },
      );
      return path;
    };
    const key = join(temporary, "key");
    writeFileSync(key, nix("key", "generate-secret", "--key-name", "main-1"));
    const publicKey = execFileSync(
      nixBin,
      ["key", "convert-secret-to-public"],
      { input: readFileSync(key), encoding: "utf8" },
    ).trim();
    const signed = add("0".repeat(32), "signed", "kept\n");
    nix("store", "sign", "--key-file", key, signed);
    const planted = add("1".repeat(32), "nix-2.35.6", "planted\n");
    // Signed, but it refers to the unsigned path, so it must go too.
    const dependent = add("2".repeat(32), "uses-it", `${planted}\n`, planted);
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
    const nar = execFileSync(nixBin, ["nar", "pack", join(volume, tampered)]);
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
      // No job that runs repository code can reveal a writer token.
      expect(data.permissions).toEqual({ contents: "read" });
      if (name === "build") {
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
      const cachix = job.steps.find(
        (step: { name: string }) => step.name === "Set up Cachix",
      );
      expect(cachix.with.authToken).toBeUndefined();
      expect(readFileSync(path, "utf8")).not.toMatch(
        /secrets\.|cachix authtoken|Configure the Cachix writer token/,
      );
    }
  }
  // The template builds only; the generator adds Sign and the Push jobs.
  expect(
    Object.keys(workflow(join(root, "etc/github/workflows/build.yaml")).jobs),
  ).toEqual(["build"]);
});

// Push jobs run only pinned tools and push.ts in the main environment, and
// take what they push only from Sign, checked against the hashes Sign passed.
it("pushes Factory's npm package from Sign's output with OIDC on a GitHub-hosted runner", () => {
  const data = workflow(join(root, ".github/workflows/build.yaml"));
  expect(data.on).toEqual({ workflow_dispatch: null });
  expect(data.concurrency).toEqual({
    group: "build",
    "cancel-in-progress": false,
  });
  expectSign(data, "build");
  const { build, sign } = data.jobs;
  const push = data.jobs["push-npm"];
  // Factory has no daemon images, so it gets no Push > VCR.
  expect(Object.keys(data.jobs)).toEqual(["build", "sign", "push-npm"]);
  expect(build.steps.at(-1).run).toContain("pnpm run github:build\n");
  expect(sign.outputs).toEqual({ push: `\${{ steps.sign.outputs.push }}` });
  expect(push.name).toBe("Push > npm");
  expect(push.needs).toBe("sign");
  expect(push.if).toBe("github.ref == 'refs/heads/main'");
  expect(push.environment).toEqual({ name: "main", deployment: false });
  // npm trusted publishing accepts only GitHub-hosted runners.
  expect(push["runs-on"]).toBe("ubuntu-24.04");
  expect(push.permissions).toEqual({
    contents: "read",
    checks: "read",
    "id-token": "write",
  });
  expect(push.steps.some((step: { uses?: string }) => step.uses)).toBe(false);
  expect(push.steps[0].run).toContain("sha256sum --check --strict");
  const step = push.steps[1];
  expect(step.env).toMatchObject({
    QUANTILE_FACTORY_PUSH_HASHES: `\${{ needs.sign.outputs.push }}`,
    QUANTILE_FACTORY_NPM_PACKAGE: "@quantile-co/factory",
  });
  expect(push.steps).toHaveLength(2);
  expectStep(push.steps[0].run, step.run, "push.ts", " npm");
});
