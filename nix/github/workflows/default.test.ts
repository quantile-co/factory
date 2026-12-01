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

const root = resolve(fileURLToPath(new URL("../../../", import.meta.url)));
function workflow(path: string) {
  return parseWorkflow(readFileSync(path, "utf8"));
}

function parseWorkflow(source: string) {
  return JSON.parse(
    execFileSync("yq", ["--output-format=json", "."], {
      input: source,
      encoding: "utf8",
    }),
  );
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
      pnpm: `if [ "$1" = install ]; then observe install; else [ "$1:$2" = "run:github:$PHASE" ]; printf "%s:%s:%s\\n" "$2" "$NIX_CACHE_PRIVATE_KEY" "\${HINDSIGHT_API_TOKEN-}" >> "$HOME/observed"; fi`,
    }))
      writeFileSync(
        join(bin, name),
        `#!/bin/sh\nset -eu\nobserve() { [ -z "\${NIX_CACHE_PRIVATE_KEY+x}" ] && [ -z "\${HINDSIGHT_API_TOKEN+x}" ] || exit 91; echo "$1" >> "$HOME/observed"; }\n${body}\n`,
        { mode: 0o755 },
      );
    execFileSync("bash", ["-e", "-o", "pipefail", "-c", script], {
      cwd: dir,
      env: {
        HOME: dir,
        PATH: `${bin}:${process.env.PATH}`,
        PHASE: phase,
        NIX_CACHE_PRIVATE_KEY: "fixture-key",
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
        `github:${phase}:fixture-key:${memory ? "fixture-memory" : ""}`,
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
          { quantile-co.factory.github.workflows = {
              context = "${context}";
              nixCache = "namespace";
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
    expect(Object.keys(parseWorkflow(files[phase]).jobs).sort()).toEqual(
      [layer, "reject-ref"].sort(),
    );
  }
  expect(
    parseWorkflow(files.apply).on.workflow_dispatch.inputs.gh_plan_ref.required,
  ).toBe(true);
});

it("keeps public Check and Test isolated even when cache options are selected", () => {
  const files = namespaceWorkflows("public");
  for (const [name, source] of Object.entries(files))
    if (name !== "check" && name !== "test")
      expect(source).not.toContain("/opt/factory-github/bin/job-started.sh");
  for (const name of ["check", "test"]) {
    const path = join(root, `.github/workflows/${name}.yaml`);
    expect(files[name]).toBe(readFileSync(path, "utf8"));
    const data = workflow(path);
    expect(data.permissions).toEqual({ contents: "read" });
    expect(data.jobs.all.environment).toBeUndefined();
    const steps = data.jobs.all.steps;
    expect(
      steps.filter(
        (s: { run?: string }) =>
          s.run === "/opt/factory-github/bin/job-started.sh",
      ),
    ).toEqual([steps[0]]);
    expect(steps[1].with["persist-credentials"]).toBe(false);
    expect(files[name]).not.toMatch(
      /secrets\.|nscloud-cache-action|cachix\/cachix-action|NIX_CACHE_|remote:|id-token|pull_request_target/,
    );
    expect(files[name]).toContain("TURBO_CACHE: local:rw");
    if (name === "check") {
      expect(data.name).toBe("Check");
      expect(data.jobs.all.name).toBe("All");
      expect(data.jobs.all.if).toBeUndefined();
      expect(Object.keys(data.on).sort()).toEqual([
        "pull_request",
        "push",
        "workflow_dispatch",
      ]);
      expect(data.on.push["branches-ignore"]).not.toContain("main");
    }
  }
});

it("keeps internal checks and tests unprivileged and reserves signing for protected tasks", () => {
  const temporary = mkdtempSync(join(tmpdir(), "factory-namespace-workflow-"));
  try {
    const files = namespaceWorkflows("internal");
    for (const [name, source] of Object.entries(files)) {
      const path = join(temporary, `${name}.yaml`);
      writeFileSync(path, source as string);
      const data = workflow(path);
      const ordinary = name === "check" || name === "test";
      if (!ordinary) {
        const rejection = data.jobs["reject-ref"];
        expect(rejection.environment).toBe(
          name === "codeQuality" ? undefined : "prod",
        );
        expect(rejection.if).toBe(
          "github.event_name == 'workflow_dispatch' && github.ref != 'refs/heads/main'",
        );
        expect(rejection.permissions).toEqual({});
        expect(rejection.steps).toEqual([
          { name: "Refuse non-main dispatch", run: "exit 1" },
        ]);
        delete data.jobs["reject-ref"];
      }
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
            : ["plan", "apply"].includes(name)
              ? { contents: "read", "id-token": "write" }
              : { contents: "read" },
        );
        const tasks = job.steps.filter(
          (step) => step.env?.NIX_CACHE_PROVIDER === "namespace",
        );
        expect(
          job.steps.filter(
            (s) => s.run === "/opt/factory-github/bin/job-started.sh",
          ),
        ).toEqual([job.steps[0]]);
        expect(job.environment).toBe(
          ordinary || name === "codeQuality" ? undefined : "prod",
        );
        if (ordinary) {
          expect(data.permissions).toEqual({ contents: "read" });
          expect(job.if).toBe(
            name === "check"
              ? "github.event_name != 'pull_request' || github.event.pull_request.head.repo.id == github.event.repository.id"
              : "github.event_name == 'workflow_dispatch' && github.ref_type == 'branch'",
          );
          expect(source).toContain("secrets.TURBO_TOKEN");
          expect(source).toContain("local:rw,remote:r'");
          expect(source).not.toContain("remote:rw");
          expect(tasks).toHaveLength(0);
          expect(source).not.toContain("NIX_CACHE_PRIVATE_KEY");
          continue;
        }
        expect(job.if).toContain("github.ref == 'refs/heads/main'");
        if (name === "codeQuality") continue;
        expect(source).not.toContain("cachix/cachix-action@");
        expect(tasks).toHaveLength(1);
        expect(tasks[0].env?.NIX_CACHE_PUBLIC_KEY).toBe(
          `\${{ vars.NIX_CACHE_PUBLIC_KEY }}`,
        );
        expect(tasks[0].env?.NIX_CACHE_PRIVATE_KEY).toBe(
          `\${{ secrets.NIX_CACHE_PRIVATE_KEY }}`,
        );
        verifyTaskScope(tasks[0].run ?? "", name);
        expect(
          job.steps.filter((step) => step.env?.NIX_CACHE_PRIVATE_KEY),
        ).toHaveLength(1);
        expect(
          job.steps.some((step) => step.name === "Publish Namespace Nix cache"),
        ).toBe(false);
      }
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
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
      const { "reject-ref": rejection, ...tasksByLayer } = workflow(path).jobs;
      expect(rejection.environment).toBe("prod");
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
        if (layer === "reject-ref") {
          expect(job.environment).toBe("prod");
          expect(job.steps[0].run).toBe("exit 1");
          continue;
        }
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
