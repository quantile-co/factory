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

// Run just the rendered task step; neither provisioning nor a real phase can execute.
function verifyTaskScope(script: string, phase: string) {
  const dir = mkdtempSync(join(tmpdir(), "workflow-scope-"));
  const memory = phase !== "build";
  try {
    const bin = join(dir, "bin");
    mkdirSync(bin);
    for (const [name, body] of Object.entries({
      nix: 'observe nix; printf "%s\\n" "$HOME"',
      direnv:
        'observe "direnv-$1"; if [ "$1" = exec ]; then shift 2; exec "$@"; fi',
      pnpm: `if [ "$1" = install ]; then observe install; else [ "$1:$2" = "run:github:$PHASE" ]; printf "%s:%s\\n" "$2" "\${HINDSIGHT_API_TOKEN-}" >> "$HOME/observed"; fi`,
    }))
      writeFileSync(
        join(bin, name),
        `#!/bin/sh\nset -eu\nobserve() { [ -z "\${HINDSIGHT_API_TOKEN+x}" ] || exit 91; echo "$1" >> "$HOME/observed"; }\n${body}\n`,
        { mode: 0o755 },
      );
    execFileSync("bash", ["-e", "-o", "pipefail", "-c", script], {
      cwd: dir,
      env: {
        HOME: dir,
        PATH: `${bin}:${process.env.PATH}`,
        PHASE: phase,
        ...(memory ? { HINDSIGHT_API_TOKEN: "fixture-memory" } : {}),
      },
    });
    const observed = readFileSync(join(dir, "observed"), "utf8")
      .trim()
      .split("\n");
    expect(observed).toEqual(
      expect.arrayContaining([
        "nix",
        "install",
        "direnv-allow",
        "direnv-export",
        `github:${phase}:${memory ? "fixture-memory" : ""}`,
      ]),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function expectProtected(job: { if: string; environment: string }) {
  expect(job.if).toContain("github.event_name == 'workflow_dispatch'");
  expect(job.if).toContain("github.ref == 'refs/heads/main'");
  expect(job.environment).toBe("prod");
}

function namespaceWorkflows(
  context: "public" | "internal",
  bank = true,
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
          ${root}/nix/hindsight
          { quantile-co.factory.nixcache = {
              publicKey = "fixture-cache:public";
              tenant = "tenant_fixture";
              signingSecret = "sec_fixture";
          }; }
          ${bank ? '{ quantile-co.factory.hindsight.bankId = "example--repo"; }' : "{}"}
          { quantile-co.factory.github.workflows = {
              context = "${context}";
              nixCache = "${nixCache}";
              turboCache = "namespace";
              goCaches = true;
          }; }
        ];
      }).config.quantile-co.factory.github.workflows;
    in builtins.mapAttrs (name: _: builtins.readFile workflows.\${name}.configFile) {
      check = null; test = null; build = null; plan = null; apply = null; codeQuality = null;
    }`,
      ],
      { encoding: "utf8" },
    ),
  );
}

it("renders selected workflows as readable data without building for the target platform", () => {
  const files = JSON.parse(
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
          { quantile-co.factory.github.workflows = {
              layers = [ "infrastructure" ];
              build.layers = [ "application" ];
          }; }
        ];
      }).config.quantile-co.factory.github.workflows;
    in builtins.mapAttrs (_: phase: builtins.readFile workflows.\${phase}.configFile) {
      build = "build"; plan = "plan"; apply = "apply";
    }`,
      ],
      { encoding: "utf8" },
    ),
  );
  for (const [phase, layer] of [
    ["build", "application"],
    ["plan", "infrastructure"],
    ["apply", "infrastructure"],
  ]) {
    expect(Object.keys(parseWorkflow(files[phase]).jobs)).toEqual([layer]);
  }
  expect(
    parseWorkflow(files.apply).on.workflow_dispatch.inputs.gh_plan_ref.required,
  ).toBe(true);
});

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

it("keeps public Check and Test free of secrets and environments while they use the Nix cache", () => {
  const files = namespaceWorkflows("public");
  const temporary = mkdtempSync(join(tmpdir(), "factory-public-workflow-"));
  try {
    for (const name of ["check", "test"]) {
      const path = join(temporary, `${name}.yaml`);
      writeFileSync(path, files[name]);
      const data = workflow(path);
      expect(data.permissions).toEqual({
        contents: "read",
        "id-token": "write",
      });
      expect(data.jobs.all.environment).toBeUndefined();
      const steps = data.jobs.all.steps;
      expect(steps[0].with["persist-credentials"]).toBe(false);
      expect(files[name]).not.toMatch(
        /secrets\.|nscloud-cache-action|NIX_CACHE_PRIVATE_KEY|TURBO_|pull_request_target/,
      );
      const task = steps.at(-1);
      expectCacheTask(task);
      expect(task.run).toContain(`pnpm run github:${name}\n`);
      if (name === "check") {
        expect(data.name).toBe("Check");
        expect(data.jobs.all.name).toBe("All");
        expect(data.jobs.all.if).toBeUndefined();
        expect(Object.keys(data.on).sort()).toEqual([
          "pull_request",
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
      writeFileSync(path, source as string);
      const data = workflow(path);
      const ordinary = name === "check" || name === "test";
      for (const job of Object.values(data.jobs) as Array<{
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
      }>) {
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
            : { contents: "read", "id-token": "write" },
        );
        const tasks = job.steps.filter(
          (step) => step.env?.NIX_CACHE_PROVIDER === "namespace",
        );
        // Runners need no job hook, tailnet enrollment or telemetry settings.
        expect(job.steps[0].name).toBe("Check out repository");
        expect(source).not.toMatch(
          /\/opt\/factory-github|tailscale\.spec|OTEL_/,
        );
        expect(job.environment).toBe(
          ordinary || name === "codeQuality" ? undefined : "prod",
        );
        expect(source).not.toContain("NIX_CACHE_PRIVATE_KEY");
        expect(source).not.toContain("TURBO_");
        if (name === "codeQuality") {
          expect(tasks).toHaveLength(0);
          continue;
        }
        expect(tasks).toHaveLength(1);
        expectCacheTask(tasks[0]);
        if (ordinary) {
          expect(job.if).toBe(
            name === "check"
              ? "github.event_name != 'pull_request' || github.event.pull_request.head.repo.id == github.event.repository.id"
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
      const files = namespaceWorkflows("public", true, nixCache);
      for (const name of ["check", "test", "build", "plan", "apply"]) {
        const path = join(temporary, `${nixCache}-${name}.yaml`);
        writeFileSync(path, files[name]);
        const data = workflow(path);
        // Plan and Apply request OIDC for GCP regardless of the Nix cache.
        if (!["plan", "apply"].includes(name))
          expect(data.permissions["id-token"]).toBe(
            nixCache === "namespace" ? "write" : undefined,
          );
        expect(files[name]).not.toContain("TURBO_");
        for (const job of Object.values(data.jobs) as Array<{
          steps: Array<{
            uses?: string;
            with?: Record<string, string>;
            env?: Record<string, string>;
          }>;
        }>) {
          const cachix = job.steps.find((step) =>
            step.uses?.startsWith("cachix/cachix-action@"),
          );
          expect(cachix?.with?.name).toBe(`\${{ github.repository_owner }}`);
          expect(cachix?.with?.authToken).toBe(
            nixCache === "cachix" ? "injected-by-namespace-egress" : undefined,
          );
          const tasks = job.steps.filter(
            (step) => step.env?.NIX_CACHE_PROVIDER,
          );
          expect(tasks).toHaveLength(1);
          if (nixCache === "namespace") expectCacheTask(tasks[0]);
          else
            expect(
              Object.keys(tasks[0].env ?? {}).filter((key) =>
                key.startsWith("NIX_CACHE_"),
              ),
            ).toEqual(["NIX_CACHE_PROVIDER"]);
        }
      }
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("omits the bank credential when no bank is configured", () => {
  const { plan, apply } = namespaceWorkflows("public", false);
  expect(plan + apply).not.toContain("HINDSIGHT_API_TOKEN");
});

it("isolates protected Hindsight credentials during setup", () => {
  const temporary = mkdtempSync(join(tmpdir(), "factory-hindsight-workflow-"));
  try {
    const files = namespaceWorkflows("public");
    for (const [name, source] of Object.entries(files)) {
      if (!["plan", "apply"].includes(name)) {
        expect(source).not.toContain("HINDSIGHT_API_TOKEN");
        continue;
      }
      const path = join(temporary, `${name}.yaml`);
      writeFileSync(path, source);
      const tasksByLayer = workflow(path).jobs;
      for (const job of Object.values(tasksByLayer) as Array<{
        if: string;
        environment: string;
        steps: Array<{ env?: Record<string, string>; run?: string }>;
      }>) {
        expectProtected(job);
        const tasks = job.steps.filter((step) => step.env?.HINDSIGHT_API_TOKEN);
        expect(tasks).toHaveLength(1);
        expect(tasks[0].env?.HINDSIGHT_API_TOKEN).toBe(
          `\${{ secrets.HINDSIGHT_API_TOKEN }}`,
        );
        verifyTaskScope(tasks[0].run ?? "", name);
      }
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("runs layer-specific workflow tasks at the repository root and forwards failures", () => {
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
const entry = args.indexOf("apps/github/cli.ts");
if (entry !== -1) {
  require("node:fs").writeFileSync(process.env.TEST_WORKFLOW_RESULT, JSON.stringify({
    cwd: process.cwd(), args: args.slice(entry + 1),
    cache: args[entry + 1] === "build" ? process.env.TURBO_CACHE : null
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
    const sentinel = join(temporary, "must-not-exist");
    const planReference = `'"; $(touch ${sentinel})`;
    for (const [phase, code] of [
      ["build", 0],
      ["plan", 0],
      ["apply", 23],
    ] as const) {
      const data = workflow(
        join(root, "etc/github/workflows", `${phase}.yaml`),
      );
      for (const layer of ["infrastructure", "application"]) {
        const step = data.jobs[layer].steps.at(-1);
        expect(Object.keys(step.env ?? {})).toEqual(
          phase === "build"
            ? ["TURBO_TOKEN"]
            : ["GH_REPO_TOKEN", ...(phase === "apply" ? ["GH_PLAN_REF"] : [])],
        );
        if (phase === "apply")
          expect(step.env.GH_PLAN_REF).toBe(`\${{ inputs.gh_plan_ref }}`);
        const script = step.run
          .replace(`\${{ vars.GCP_TF_STATE_BUCKET }}`, "private-bucket")
          .replace(`\${{ vars.GCP_WIF_POOL }}`, "approved-pool");
        const execute = (installExit = 0, token = "") =>
          spawnSync("bash", ["-e", "-o", "pipefail", "-c", script], {
            cwd: root,
            encoding: "utf8",
            env: {
              ...process.env,
              PATH: `${bin}:${process.env.PATH}`,
              GH_REPO_TOKEN: "fixture-credential",
              TURBO_TOKEN: token,
              GH_PLAN_REF: planReference,
              TEST_WORKFLOW_RESULT: resultFile,
              TEST_WORKFLOW_EXIT: String(code),
              TEST_INSTALL_EXIT: String(installExit),
              pnpm_config_offline: "true",
            },
          });
        const run = execute();
        expect(run.status, run.stderr + run.stdout).toBe(code);
        expect(JSON.parse(readFileSync(resultFile, "utf8"))).toEqual({
          cwd: root,
          cache: phase === "build" ? "local:rw" : null,
          args: [
            phase,
            "--tf-layer",
            layer,
            ...(phase === "build"
              ? []
              : [
                  "--gcp-tf-state-bucket",
                  "private-bucket",
                  "--gcp-wif-pool",
                  "approved-pool",
                ]),
            ...(phase === "apply" ? ["--gh-plan-ref", planReference] : []),
          ],
        });
        expect(existsSync(sentinel)).toBe(false);
        if (phase === "build" && layer === "infrastructure") {
          const writer = execute(0, "writer-fixture");
          expect(writer.status, writer.stderr + writer.stdout).toBe(0);
          expect(JSON.parse(readFileSync(resultFile, "utf8")).cache).toBe(
            "local:rw,remote:rw",
          );
          rmSync(resultFile);
          const failed = execute(17);
          expect(failed.status, failed.stderr + failed.stdout).toBe(17);
          expect(existsSync(resultFile)).toBe(false);
        }
      }
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("keeps protected deployment gates and signed Nix substitutions", () => {
  for (const directory of [".github/workflows", "etc/github/workflows"]) {
    for (const name of ["check", "test", "build", "plan", "apply"]) {
      const data = workflow(join(root, directory, `${name}.yaml`));
      for (const layer of Object.keys(data.jobs)) {
        const job = data.jobs[layer];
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
        // The runner profile's egress policy injects the Cachix writer token;
        // no job holds it.
        const cachix = job.steps.find((step: { uses?: string }) =>
          step.uses?.startsWith("cachix/cachix-action@"),
        );
        expect(cachix.with.authToken).toBe("injected-by-namespace-egress");
        if (!["build", "plan", "apply"].includes(name)) continue;
        expectProtected(job);
        expect(data.concurrency["cancel-in-progress"]).toBe(false);
        expect(
          job.steps.some((step: { uses?: string }) =>
            step.uses?.startsWith("actions/upload-artifact@"),
          ),
        ).toBe(false);
      }
    }
  }
});
