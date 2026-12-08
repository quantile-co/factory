#!/usr/bin/env node
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Action,
  apply,
  CommandFailure,
  plan,
  processRunner,
  type TransportOptions,
  withWorkflowTrace,
} from "@quantile-co/factory-github";
import { withNixCache } from "@quantile-co/factory-namespace";
import { withSpan } from "@quantile-co/factory-otel";
import { Command, Option } from "commander";
import { syncCodeQuality } from "../../packages/github/src/code-quality.ts";
import {
  completeRunnerJob,
  startRunnerJob,
} from "../../packages/github/src/runner/job.ts";

const deployments = {
  infrastructure: {
    directory: "tf/infrastructure",
    backendPrefix: "factory/prod/infrastructure",
  },
};

interface Options {
  gcpTfStateBucket: string;
  gcpWifPool?: string;
  ghRepoToken?: string;
  ghPlanRef?: string;
  tfLayer: keyof typeof deployments;
}
function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}
// Do not inherit ambient TF_VAR_* or backend configuration. Credentials stay out of Nix.
const environment: NodeJS.ProcessEnv = {};
for (const name of [
  "PATH",
  "HOME",
  "TMPDIR",
  "TMP",
  "TEMP",
  "SYSTEMROOT",
  "USERPROFILE",
  "SSL_CERT_FILE",
  "NIX_SSL_CERT_FILE",
  "CLOUDSDK_CONFIG",
  "CLOUDSDK_CORE_PROJECT",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE",
  "GOOGLE_GHA_CREDS_PATH",
  "CLOUDSDK_AUTH_ACCESS_TOKEN",
]) {
  if (process.env[name] !== undefined) environment[name] = process.env[name];
}
const abort = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => abort.abort());
const program = new Command()
  .name("factory-github")
  .description(
    "Repository tests, artifacts and saved-plan transport; use approved workflows.",
  );
program
  .command("build")
  .addOption(
    new Option("--tf-layer <layer>", "Repository artifact layer")
      .choices(["application"])
      .makeOptionMandatory(),
  )
  .addOption(
    new Option("--npm-token <token>", "Stage-only credential; prefer NPM_TOKEN")
      .env("NPM_TOKEN")
      .makeOptionMandatory(),
  )
  .addOption(
    new Option("--npm-package <package>", "Release selection")
      .choices(["github", "namespace", "otel", "pi"])
      .env("NPM_PACKAGE")
      .default("github"),
  )
  .action((options: { npmToken: string; npmPackage: string }) =>
    withNixCache(
      async (taskEnvironment) => {
        const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
          encoding: "utf8",
          env: taskEnvironment,
        }).trim();
        const buildEnvironment = { ...taskEnvironment };
        delete buildEnvironment.NPM_TOKEN;
        delete buildEnvironment.NPM_PACKAGE;
        delete buildEnvironment.NPM_CONFIG_USERCONFIG;
        delete buildEnvironment.npm_config_userconfig;
        const run = (task: string, env: NodeJS.ProcessEnv) => {
          const result = spawnSync("pnpm", ["run", task], {
            cwd: root,
            env,
            stdio: "inherit",
          });
          if (result.error) throw result.error;
          if (result.status !== 0)
            throw new CommandFailure(result.status ?? 1, `${task} failed`);
        };
        await withSpan("build.pack", async () =>
          run(`${options.npmPackage}:pack`, buildEnvironment),
        );
        execFileSync("git", ["diff", "--exit-code", "HEAD"], {
          cwd: root,
          env: buildEnvironment,
          stdio: "inherit",
        });
        const directory = mkdtempSync(join(tmpdir(), "factory-npm-"));
        try {
          const config = join(directory, "npmrc");
          writeFileSync(
            config,
            `//registry.npmjs.org/:_authToken=\${NPM_TOKEN}\n`,
            {
              mode: 0o600,
            },
          );
          await withSpan("build.stage", async () =>
            run(`${options.npmPackage}:stage`, {
              ...buildEnvironment,
              NPM_TOKEN: options.npmToken,
              NPM_CONFIG_USERCONFIG: config,
            }),
          );
        } finally {
          rmSync(directory, { recursive: true, force: true });
        }
      },
      process.env,
      abort.signal,
    ),
  );
for (const phase of ["plan", "apply"] as const) {
  const command = program
    .command(phase)
    .argument(
      "[command...]",
      "Optional caller command; {plan} arguments receive the exact saved-plan path",
    )
    .addOption(
      new Option(
        "--gcp-tf-state-bucket <name>",
        "State and saved-plan bucket",
      ).makeOptionMandatory(),
    )
    .addOption(
      new Option("--gcp-wif-pool <name>", "Trusted workload identity pool"),
    )
    .addOption(
      new Option(
        "--gh-repo-token <token>",
        "Repository credential; prefer GH_REPO_TOKEN",
      ).env("GH_REPO_TOKEN"),
    )
    .addOption(
      new Option("--tf-layer <layer>", "Repository deployment layer")
        .choices(Object.keys(deployments))
        .makeOptionMandatory(),
    );
  if (phase === "apply")
    command.addOption(
      new Option(
        "--gh-plan-ref <run/attempt/generation>",
        "Reviewed saved plan",
      ).makeOptionMandatory(),
    );
  command.action(async (custom: string[], options: Options) =>
    withNixCache(
      async (taskEnvironment) => {
        const deployment = deployments[options.tfLayer];
        const transport: TransportOptions = {
          bucket: options.gcpTfStateBucket,
          repositoryId: requiredEnvironment("GITHUB_REPOSITORY_ID"),
          runId: requiredEnvironment("GITHUB_RUN_ID"),
          attempt: requiredEnvironment("GITHUB_RUN_ATTEMPT"),
          scratchDirectory: requiredEnvironment("RUNNER_TEMP"),
          signal: abort.signal,
        };
        const vars: NodeJS.ProcessEnv = {
          ...environment,
          NIX_CONFIG: taskEnvironment.NIX_CONFIG,
          TF_IN_AUTOMATION: "true",
          TF_INPUT: "0",
          GH_REPO: requiredEnvironment("GITHUB_REPOSITORY"),
        };
        if (options.ghRepoToken !== undefined) {
          vars.GITHUB_TOKEN = options.ghRepoToken;
          vars.REST_API_BEARER = options.ghRepoToken;
        }
        if (options.gcpWifPool !== undefined)
          vars.TF_VAR_gcp_wif_pool = options.gcpWifPool;
        // Explicit native ephemeral input: never persisted in plans or state.
        vars.TF_VAR_hindsight_api_token = requiredEnvironment(
          "HINDSIGHT_API_TOKEN",
        );
        const provider = processRunner(vars);
        const action: Action = async ({ planFile, logFile, signal }) => {
          if (custom.length) {
            await provider(
              custom[0],
              custom
                .slice(1)
                .map((value) => value.replaceAll("{plan}", planFile)),
              { logFile, append: true, signal },
            );
            return;
          }
          await provider(
            "tofu",
            [
              `-chdir=${deployment.directory}`,
              "init",
              "-input=false",
              "-lockfile=readonly",
              `-backend-config=bucket=${options.gcpTfStateBucket}`,
              `-backend-config=prefix=${deployment.backendPrefix}`,
            ],
            { logFile, append: true, signal },
          );
          await provider(
            "tofu",
            phase === "plan"
              ? [
                  `-chdir=${deployment.directory}`,
                  "plan",
                  "-input=false",
                  "-no-color",
                  `-out=${planFile}`,
                ]
              : [
                  `-chdir=${deployment.directory}`,
                  "apply",
                  "-input=false",
                  planFile,
                ],
            { logFile, append: true, signal },
          );
        };
        const storage = processRunner(environment);
        if (phase === "plan") {
          await plan(
            {
              ...transport,
              summaryFile: requiredEnvironment("GITHUB_STEP_SUMMARY"),
            },
            action,
            storage,
          );
        } else {
          if (options.ghPlanRef === undefined || options.ghPlanRef === "")
            throw new Error("Missing GH_PLAN_REF");
          await apply(
            { ...transport, planReference: options.ghPlanRef },
            action,
            storage,
          );
        }
      },
      process.env,
      abort.signal,
    ),
  );
}
program
  .command("code-quality")
  .description("Sync open GitHub Code Quality findings to one tracking issue")
  .action(async () => {
    const result = await syncCodeQuality({
      repository: process.env.GITHUB_REPOSITORY ?? "",
      token: process.env.GH_TOKEN ?? "",
      apiUrl: process.env.GITHUB_API_URL,
      serverUrl: process.env.GITHUB_SERVER_URL,
    });
    console.log(`Code Quality tracking issue: ${result}`);
  });
const runner = program
  .command("runner")
  .description("Manage the self-hosted runner collector");
runner.command("job-started").action(() => startRunnerJob(process.env));
runner.command("job-completed").action(() => completeRunnerJob(process.env));
// Check and Test share the Nix cache wrapper; Test runs the checks first.
for (const task of ["check", "test"])
  program.command(task).action(() =>
    withNixCache(
      async (environment) => {
        await new Promise<void>((resolve, reject) => {
          const child = spawn("pnpm", ["run", task], {
            env: environment,
            stdio: "inherit",
            signal: abort.signal,
          });
          let failure: Error | undefined;
          child.on("error", (error) => {
            failure = error;
          });
          child.on("close", (code) => {
            if (code === 0 && !failure) resolve();
            else
              reject(
                failure ?? new CommandFailure(code ?? 1, `${task} failed`),
              );
          });
        });
      },
      process.env,
      abort.signal,
    ),
  );

try {
  await withWorkflowTrace("factory.github", () => program.parseAsync());
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = abort.signal.aborted
    ? 130
    : error instanceof CommandFailure
      ? error.exitCode
      : 1;
}
