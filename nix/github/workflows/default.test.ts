import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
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
import { parse as parseWorkflow } from "yaml";

const root = resolve(fileURLToPath(new URL("../../../", import.meta.url)));
function workflow(path: string) {
  return parseWorkflow(readFileSync(path, "utf8"));
}

// Build's publishing jobs run no repository code and use no caches.
const publishers = new Set(["release", "npm", "vcr"]);
function repositoryJobs<T>(data: { jobs: Record<string, T> }): T[] {
  return Object.entries(data.jobs)
    .filter(([id]) => !publishers.has(id))
    .map(([, job]) => job);
}

function expectProtected(job: { if: string; environment?: string }) {
  expect(job.if).toContain("github.event_name == 'workflow_dispatch'");
  expect(job.if).toContain("github.ref == 'refs/heads/main'");
  // #215 adds environment: main to the publishing jobs.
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
              build.npm.package = "@acme/site";
              build.vcr = { teamId = "team_acme"; teamSlug = "acme"; project = "site"; };
          }; }
        ];
      }).config.quantile-co.factory.github.workflows;
    in builtins.mapAttrs (name: _: builtins.readFile workflows.\${name}.configFile) {
      check = null; test = null; build = null; codeQuality = null;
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

// Stage signs and pushes caches after the job that staged (All, or Build's
// build job) on main, on a raw runner without the cache volume, and runs only
// pinned tools: no checkout, no install and no repository scripts.
function expectStage(
  data: {
    jobs: Record<
      string,
      {
        needs?: string;
        if?: string;
        "runs-on": string;
        permissions?: Record<string, string>;
        steps: Array<{
          name?: string;
          uses?: string;
          run?: string;
          if?: string;
          with?: Record<string, string>;
        }>;
      }
    >;
  },
  staged: "all" | "build",
) {
  const { [staged]: job, stage } = data.jobs;
  expect(Object.keys(data.jobs).filter((id) => !publishers.has(id))).toEqual([
    staged,
    "stage",
  ]);
  expect(job.permissions).toBeUndefined();
  expect(stage.needs).toBe(staged);
  expect(stage.if).toBe("github.ref == 'refs/heads/main'");
  expect(stage["runs-on"]).toBe("nscloud-ubuntu-24.04-amd64-2x4");
  expect(stage.permissions).toEqual({ contents: "read", "id-token": "write" });
  expect(JSON.stringify(stage.steps)).not.toMatch(
    /actions\/checkout|nscloud-cache-action|pnpm |direnv|install-nix-action/,
  );
  expect(stage.steps[0].uses).toMatch(
    /^actions\/download-artifact@[0-9a-f]{40}$/,
  );
  expect(stage.steps[1].run).toContain("sha256sum --check --strict");
  // Stage runs the reviewed stage.ts, inlined verbatim.
  const script = readFileSync(
    join(root, "packages/namespace/src/stage.ts"),
    "utf8",
  );
  expect(stage.steps[2].run).toContain(`<<'STAGE'\n${script}STAGE\n`);
  // The staging job uploads what it built only on main.
  expect(
    job.steps.find(
      (step) => step.name === "Upload what this job built for Stage",
    ),
  ).toMatchObject({
    if: "github.ref == 'refs/heads/main'",
    with: { name: "stage" },
  });
}

it("keeps public Check and Test free of secrets and environments while they use the Nix cache", () => {
  const files = namespaceWorkflows("public");
  const temporary = mkdtempSync(join(tmpdir(), "factory-public-workflow-"));
  try {
    for (const name of ["check", "test"]) {
      const path = join(temporary, `${name}.yaml`);
      writeFileSync(path, files[name]);
      const data = workflow(path);
      expect(data.permissions).toEqual({ contents: "read" });
      expect(data.jobs.all.environment).toBeUndefined();
      expectStage(data, "all");
      const steps = data.jobs.all.steps;
      expect(steps[0].with["persist-credentials"]).toBe(false);
      expect(files[name]).not.toMatch(
        /secrets\.|nscloud-cache-action|NIX_CACHE_PRIVATE_KEY|^\s+TURBO_(?!TEAM: main$)|pull_request/,
      );
      const task = steps.at(-2);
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
      for (const job of repositoryJobs<{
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
      }>(data)) {
        if (job === data.jobs.stage) {
          expectStage(data, name === "build" ? "build" : "all");
          continue;
        }
        const paths = job.steps.flatMap(
          (step) => step.with?.path?.split("\n") ?? [],
        );
        if (name !== "codeQuality")
          expect(paths).toContain("/home/runner/.cache/pnpm-store");
        for (const path of [
          "/home/runner/go/pkg/mod",
          "/home/runner/.cache/go-build",
        ])
          expect(paths.includes(path)).toBe(ordinary);
        const permissions = job.permissions ?? data.permissions;
        expect(permissions).toEqual(
          name === "codeQuality"
            ? { contents: "read", "code-quality": "read", issues: "write" }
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
        if (name === "codeQuality") {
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
        expect(data.permissions["id-token"]).toBeUndefined();
        expect(files[name]).not.toMatch(/^\s+TURBO_(?!TEAM: main$)/m);
        expectStage(data, name === "build" ? "build" : "all");
        expect(data.jobs.stage.steps[2].env).toMatchObject({
          NIX_CACHE_PROVIDER: nixCache,
        });
        // Only Stage reveals the Cachix writer token.
        expect(files[name]).not.toContain("cachix authtoken");
        delete data.jobs.stage;
        for (const job of repositoryJobs<{
          steps: Array<{
            uses?: string;
            with?: Record<string, string>;
            env?: Record<string, string>;
          }>;
        }>(data)) {
          const cachix = job.steps.find(
            (step) => step.uses?.startsWith("cachix/cachix-action@") === true,
          );
          expect(cachix?.with?.name).toBe(`\${{ github.repository_owner }}`);
          expect(cachix?.with?.authToken).toBeUndefined();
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
          // Every job that runs repository code stages for Stage on main.
          expect(tasks[0].env?.QUANTILE_CACHE_STAGE_DIR).toBe(
            `\${{ github.ref == 'refs/heads/main' && format('{0}/stage', runner.temp) || '' }}`,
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
    ).jobs.build.steps.find(
      (entry: { name: string }) => entry.name === "Build",
    );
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

it("keeps protected deployment gates and signed Nix substitutions", () => {
  for (const directory of [".github/workflows", "etc/github/workflows"]) {
    for (const name of ["check", "test", "build"]) {
      const path = join(root, directory, `${name}.yaml`);
      const data = workflow(path);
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
      // Only Stage reveals the Cachix writer token; jobs that run repository
      // code only read Cachix.
      const steps = job.steps.map((step: { name: string }) => step.name);
      const cachix = steps.indexOf("Set up Cachix");
      expect(steps).not.toContain("Configure the Cachix writer token");
      expect(job.steps[cachix].with.authToken).toBeUndefined();
      expect(data.permissions).toEqual({ contents: "read" });
      if (name === "build") {
        expect(readFileSync(path, "utf8")).not.toMatch(
          /secrets\.|^ *environment:/m,
        );
        expect(data.concurrency["cancel-in-progress"]).toBe(false);
        expectProtected(job);
      }
    }
  }
});

// Each enabled target publishes from its own job. With Stage, they are the
// only jobs that can request an OIDC token, running pinned tools and no
// repository code.
it("splits Build into a build job without OIDC and one publishing job per target", () => {
  const temporary = mkdtempSync(join(tmpdir(), "factory-build-targets-"));
  try {
    const path = join(temporary, "build.yaml");
    writeFileSync(path, namespaceWorkflows("public", "cachix").build);
    const data = workflow(path);
    expect(data.on).toEqual({ workflow_dispatch: null });
    expect(data.permissions).toEqual({ contents: "read" });
    expect(Object.keys(data.jobs)).toEqual([
      "build",
      "release",
      "npm",
      "vcr",
      "stage",
    ]);
    expectStage(data, "build");
    const { build, release, npm, vcr } = data.jobs;
    expect(build.permissions).toBeUndefined();
    expect(build.outputs.sha256).toBe(`\${{ steps.build.outputs.sha256 }}`);
    expect(build.steps.at(-1).with).toMatchObject({
      name: "build",
      path: "dist/build/",
    });
    expect(release.needs).toBe("build");
    expect(release.permissions).toEqual({ checks: "read", contents: "write" });
    expect(npm.needs).toEqual(["build", "release"]);
    expect(vcr.needs).toBe("build");
    for (const job of [npm, vcr])
      expect(job.permissions).toEqual({
        contents: "read",
        "id-token": "write",
      });
    for (const job of [release, npm, vcr]) {
      // npm trusted publishing accepts only GitHub-hosted runners.
      expect(job["runs-on"]).toBe("ubuntu-24.04");
      // They inherit Build's main-only gate through needs.
      expect(job.if).toBeUndefined();
      const text = JSON.stringify(job.steps);
      expect(text).not.toMatch(
        /actions\/checkout@|pnpm|direnv|nscloud-cache-action|@[a-zA-Z]+@/,
      );
      // Each run step finds its tools only on pinned store paths.
      const fetch = job.steps.find(
        (step: { name: string }) => step.name === "Fetch pinned tools",
      );
      const paths: string[] =
        fetch.run.match(/\/nix\/store\/[a-z0-9]{32}-[^\s/]+/g) ?? [];
      expect(paths.length).toBeGreaterThan(0);
      expect(fetch.run).toContain(
        `printf '%s\\n' ${[...new Set(paths)].map((p) => `${p}/bin`).join(" ")} >> "$GITHUB_PATH"`,
      );
    }
    const stage = npm.steps.at(-1).run;
    expect(stage).toContain(
      'node "$RUNNER_TEMP/stage.mts" "@acme/site" "$TAG" "$SHA256"',
    );
    expect(stage).toContain('execFileSync("npm", ["stage", "publish", path]');
    expect(vcr.steps.at(-1).env).toEqual({
      QUANTILE_VERCEL_TEAM_ID: "team_acme",
      QUANTILE_VERCEL_TEAM_SLUG: "acme",
      QUANTILE_VERCEL_PROJECT: "site",
    });
    expect(vcr.steps.at(-1).run).toContain("skopeo --policy");
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("generates Factory's Build with only the npm target for @quantile-co/factory", () => {
  const data = workflow(join(root, ".github/workflows/build.yaml"));
  expect(Object.keys(data.jobs)).toEqual(["build", "release", "npm", "stage"]);
  expect(data.jobs.npm.steps.at(-1).run).toContain(
    '"@quantile-co/factory" "$TAG" "$SHA256"',
  );
});
