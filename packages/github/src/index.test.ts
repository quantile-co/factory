import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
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
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import {
  type Action,
  apply,
  buildImage,
  CommandFailure,
  plan,
  processRunner,
  publishNixCache,
} from "./index.ts";

it.each([undefined, "application"])(
  "builds, publishes and records the exact image receipt with layer=%s",
  async (layer) => {
    const directory = mkdtempSync(join(tmpdir(), "factory-image-"));
    const repository = "us-central1-docker.pkg.dev/example/images/service";
    const digest = `sha256:${"b".repeat(64)}`;
    const signal = new AbortController().signal;
    const options = {
      bucket: "example-tf-state",
      project: "example",
      repositoryId: "123",
      runId: "456",
      attempt: "1",
      source: "a".repeat(40),
      repository,
      installable: ".#service-image",
      directory,
      layer,
      signal,
    };
    const archive = `/nix/store/image-${options.runId}-${options.attempt}`;
    const upload = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input);
        expect(url.origin + url.pathname).toBe(
          "https://storage.googleapis.com/upload/storage/v1/b/example-tf-state/o",
        );
        expect(Object.fromEntries(url.searchParams)).toEqual({
          uploadType: "media",
          name: "builds/123/456/1/build.json",
          ifGenerationMatch: "0",
          fields: "generation",
        });
        expect(init?.method).toBe("POST");
        expect(init?.signal).toBe(signal);
        expect(new Headers(init?.headers).get("authorization")).toBe(
          "Bearer fixture-token",
        );
        if (typeof init?.body !== "string")
          throw new Error("Expected JSON body");
        expect(JSON.parse(init.body)).toEqual({
          ...(layer === undefined ? {} : { layer }),
          repositoryId: "123",
          runId: "456",
          attempt: "1",
          source: options.source,
          image: `${repository}@${digest}`,
        });
        return Response.json({ generation: "42" });
      });
    try {
      const result = await buildImage(
        options,
        async (program, args, execution) => {
          expect(program).toBe("nix");
          expect(args).toEqual([
            "build",
            options.installable,
            "--no-link",
            "--print-out-paths",
          ]);
          expect(execution?.signal).toBe(signal);
          return archive;
        },
        async (program, args, execution) => {
          expect(execution?.signal).toBe(signal);
          if (program === "gcloud" && args[0] === "auth")
            return "fixture-token";
          expect(program).toBe("skopeo");
          const outputPath = (flag: string) => {
            const index = args.indexOf(flag);
            expect(index).toBeGreaterThan(-1);
            const path = args[index + 1];
            expect(dirname(path)).toBe(directory);
            return path;
          };
          const authfile = outputPath("--authfile");
          if (args[0] === "login") {
            expect(execution?.input).toBe("fixture-token");
            expect(args.at(-1)).toBe("us-central1-docker.pkg.dev");
            expect(args).toContain("--password-stdin");
            writeFileSync(authfile, "{}");
          } else if (args[0] === "copy") {
            expect(lstatSync(authfile).mode & 0o777).toBe(0o600);
            expect(args.slice(-2)).toEqual([
              `docker-archive:${archive}`,
              `docker://${repository}:456-1`,
            ]);
            writeFileSync(outputPath("--digestfile"), digest);
          } else throw new Error("Unexpected command");
          return "";
        },
      );
      expect(result).toEqual({
        reference: "456/1/42",
        image: `${repository}@${digest}`,
      });
      expect(upload).toHaveBeenCalledOnce();
    } finally {
      upload.mockRestore();
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

it("identifies the failed registry operation without exposing its arguments or output", async () => {
  const root = mkdtempSync(join(tmpdir(), "factory-registry-"));
  try {
    writeFileSync(
      join(root, "skopeo"),
      "#!/bin/sh\necho private >&2\nexit 17\n",
      {
        mode: 0o755,
      },
    );
    const run = processRunner({ PATH: root });
    for (const operation of ["login", "copy"]) {
      await expect(run("skopeo", [operation, "private"])).rejects.toMatchObject(
        {
          exitCode: 17,
          message: `skopeo ${operation} failed`,
        },
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("GitHub Test runs the ordinary test task without a signing secret and forwards failure", () => {
  const root = mkdtempSync(join(tmpdir(), "factory-github-test-"));
  try {
    const pnpm = join(root, "pnpm");
    writeFileSync(
      pnpm,
      `#!${process.execPath}\nif (process.env.NIX_CACHE_PRIVATE_KEY) process.exit(80);\nprocess.exit(process.argv[2] === "test" ? 17 : 81);\n`,
    );
    chmodSync(pnpm, 0o755);
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        fileURLToPath(new URL("../../../apps/github/cli.ts", import.meta.url)),
        "test",
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${root}:${process.env.PATH}`,
          NIX_CACHE_PROVIDER: "cachix",
          NIX_CACHE_PRIVATE_KEY: "fixture-private",
        },
      },
    );
    expect(result.status, result.stderr).toBe(17);
    expect(result.stdout + result.stderr).not.toContain("fixture-private");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("loads the packed GitHub library with its published declarations and dependencies", () => {
  const root = mkdtempSync(join(tmpdir(), "factory-github-packed-"));
  try {
    const archive = join(root, "transport.tgz");
    execFileSync("pnpm", ["pack", "--out", archive], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      encoding: "utf8",
    });
    const telemetry = join(root, "otel.tgz");
    execFileSync("pnpm", ["pack", "--out", telemetry], {
      cwd: fileURLToPath(new URL("../../otel", import.meta.url)),
    });
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({
        private: true,
        dependencies: { "@quantile-co/factory-github": "file:transport.tgz" },
      }),
    );
    writeFileSync(
      join(root, "pnpm-workspace.yaml"),
      "overrides:\n  '@quantile-co/factory-otel': file:otel.tgz\n",
    );
    execFileSync(
      "pnpm",
      [
        "install",
        "--prefer-offline",
        "--ignore-scripts",
        "--no-frozen-lockfile",
      ],
      { cwd: root, stdio: "pipe" },
    );
    writeFileSync(
      join(root, "consumer.mts"),
      `
      import { plan, type TransportOptions, type Action, type Execute } from "@quantile-co/factory-github";
      export function preview(opts: TransportOptions, action: Action, run: Execute): Promise<string> {
        return plan({ ...opts, summaryFile: "/summary" }, action, run);
      }
    `,
    );
    const modules = fileURLToPath(
      new URL("../../../node_modules/", import.meta.url),
    );
    execFileSync(
      join(modules, ".bin/tsc"),
      [
        "--strict",
        "--noEmit",
        "--module",
        "NodeNext",
        "--types",
        "node",
        "--typeRoots",
        join(modules, "@types"),
        "consumer.mts",
      ],
      { cwd: root },
    );
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        'import { plan, apply, processRunner, publishNixCache } from "@quantile-co/factory-github"; if ([plan, apply, processRunner, publishNixCache].some(value => typeof value !== "function")) process.exit(1);',
      ],
      { cwd: root, encoding: "utf8" },
    );
    expect(result.status, result.stderr).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("cache publication validates keys and removes its private scratch after success, failure or cancellation", async () => {
  const root = mkdtempSync(join(tmpdir(), "factory-nix-cache-"));
  try {
    for (const outcome of [
      "success",
      "failure",
      "cancelled",
      "mismatch",
    ] as const) {
      const abort = new AbortController();
      let keyFile = "";
      const options = {
        scratchDirectory: root,
        privateKey: "fixture-private",
        publicKey: "fixture-public",
        signal: abort.signal,
      };
      const running = publishNixCache(
        options,
        async (program, args, execution) => {
          expect(program).toBe("nix");
          expect(execution?.signal).toBe(abort.signal);
          if (args[0] === "key") {
            expect(execution?.input).toBe("fixture-private\n");
            return outcome === "mismatch" ? "other-public" : "fixture-public";
          }
          if (args[0] === "path-info") {
            expect(args).toEqual(["path-info", "--all"]);
            return "/nix/store/restored\n/nix/store/built";
          }
          expect(args.slice(0, 3)).toEqual(["copy", "--stdin", "--to"]);
          keyFile = new URL(args[3]).searchParams.get("secret-key") ?? "";
          expect(readFileSync(keyFile, "utf8")).toBe("fixture-private\n");
          expect(lstatSync(keyFile).mode & 0o777).toBe(0o600);
          expect(lstatSync(dirname(keyFile)).mode & 0o777).toBe(0o700);
          expect(execution?.input).toBe(
            "/nix/store/restored\n/nix/store/built\n",
          );
          if (outcome === "failure")
            throw new CommandFailure(17, "copy failed");
          if (outcome === "cancelled") {
            abort.abort();
            throw new CommandFailure(130, "Command cancelled");
          }
          return "";
        },
      );
      if (outcome === "success") await running;
      else
        await expect(running).rejects.toThrow(
          outcome === "mismatch"
            ? "keys do not match"
            : outcome === "failure"
              ? "copy failed"
              : "Command cancelled",
        );
      if (outcome === "mismatch") expect(keyFile).toBe("");
      else expect(existsSync(dirname(keyFile))).toBe(false);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.each([
  ["github", 17, 0],
  ["github", 0, 23],
  ["pi", 0, 0],
] as const)(
  "Build isolates npm credentials (%s, pack=%i, stage=%i)",
  (npmPackage, packExit, stageExit) => {
    const temporary = mkdtempSync(join(tmpdir(), "factory-build-cli-"));
    try {
      const bin = join(temporary, "bin");
      mkdirSync(bin);
      const log = join(temporary, "calls");
      const git = join(bin, "git");
      writeFileSync(
        git,
        `#!${process.execPath}
const args = process.argv.slice(2).join(" ");
if (args === "rev-parse --show-toplevel") console.log(${JSON.stringify(temporary)});
else if (args !== "diff --exit-code HEAD") process.exit(80);
`,
      );
      chmodSync(git, 0o755);
      const pnpm = join(bin, "pnpm");
      writeFileSync(
        pnpm,
        `#!${process.execPath}
const fs = require("node:fs"), e = process.env, config = e.NPM_CONFIG_USERCONFIG;
fs.appendFileSync(e.TEST_BUILD_LOG, JSON.stringify({
  args: process.argv.slice(2), token: e.NPM_TOKEN, config,
  contents: config ? fs.readFileSync(config, "utf8") : undefined,
  mode: config ? fs.statSync(config).mode & 0o777 : undefined
}) + "\\n");
process.exit(Number(process.argv[3].endsWith(":pack") ? e.TEST_PACK_EXIT : e.TEST_STAGE_EXIT));
`,
      );
      chmodSync(pnpm, 0o755);
      writeFileSync(log, "");
      const result = spawnSync(
        process.execPath,
        [
          "--import",
          "tsx",
          fileURLToPath(
            new URL("../../../apps/github/cli.ts", import.meta.url),
          ),
          "build",
          "--tf-layer",
          "application",
        ],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH}`,
            NPM_TOKEN: "fixture-credential",
            NPM_PACKAGE: npmPackage,
            NPM_CONFIG_USERCONFIG: "unapproved-config",
            TEST_BUILD_LOG: log,
            TEST_PACK_EXIT: String(packExit),
            TEST_STAGE_EXIT: String(stageExit),
          },
        },
      );
      expect(result.status, result.stderr + result.stdout).toBe(
        packExit || stageExit,
      );
      expect(result.stdout + result.stderr).not.toContain("fixture-credential");
      const calls = readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(calls[0].args).toEqual(["run", `${npmPackage}:pack`]);
      expect(calls[0].token).toBeUndefined();
      expect(calls[0].config).toBeUndefined();
      expect(calls).toHaveLength(packExit ? 1 : 2);
      if (!packExit) {
        expect(calls[1].args).toEqual(["run", `${npmPackage}:stage`]);
        expect(calls[1].token).toBe("fixture-credential");
        expect(calls[1].contents).toBe(
          `//registry.npmjs.org/:_authToken=\${NPM_TOKEN}\n`,
        );
        expect(calls[1].mode).toBe(0o600);
        expect(existsSync(calls[1].config)).toBe(false);
      }
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  },
);

it.each([undefined, "tf"])(
  "preserves saved bytes, generation scoping and private failure logs with tfDirectory=%s",
  async (tfDirectory) => {
    const root = mkdtempSync(join(tmpdir(), "factory-workflow-gcs-"));
    try {
      const bin = join(root, "bin");
      mkdirSync(bin);
      function executable(name: string, code: string) {
        const file = join(bin, name);
        writeFileSync(file, `#!${process.execPath}\n${code}`);
        chmodSync(file, 0o755);
      }
      executable(
        "gcloud",
        `
const fs = require("node:fs"), path = require("node:path"), a = process.argv.slice(2), e = process.env;
fs.appendFileSync(e.FAKE_GCLOUD_CALLS, a.join(" ") + "\\n");
fs.mkdirSync(e.FAKE_STORAGE, {recursive:true});
if (a.slice(0,3).join(" ") === "storage cp --recursive") {
  if (!a.includes("--if-generation-match=0")) process.exit(80);
  fs.cpSync(a[3], path.join(e.FAKE_STORAGE,"saved-plan"), {recursive:true});
} else if (a.slice(0,3).join(" ") === "storage objects describe") console.log("42");
else if (a[0] === "storage" && a[1] === "cp" && a[2].endsWith("#42")) fs.copyFileSync(path.join(e.FAKE_STORAGE,"saved-plan/plan.tfplan"),a[3]);
else if (a[0] === "storage" && a[1] === "cp") {
  if (!a.includes("--if-generation-match=0")) process.exit(80);
  fs.copyFileSync(a[2], path.join(e.FAKE_STORAGE,path.basename(a[2])));
} else process.exit(80);
`,
      );
      executable(
        "tofu",
        `
const fs=require("node:fs"),a=process.argv.slice(2),e=process.env;
fs.appendFileSync(e.FAKE_TOFU_CALLS,a.join(" ")+"\\n");console.log("provider-private-diagnostic");
if(a.includes("init")) {
  if(!a.includes("-backend-config=bucket=private-bucket")||!a.includes("-backend-config=prefix=repository/prod"))process.exit(81);
} else if(a.includes("plan")) {
  if(e.FAKE_FAIL_PLAN==="1")process.exit(7);
  fs.writeFileSync(a.find(x=>x.startsWith("-out=")).slice(5),"reviewed saved bytes");
} else if(a.includes("apply")) {
  if(fs.readFileSync(a.at(-1),"utf8")!=="reviewed saved bytes")process.exit(82);
  if(e.FAKE_FAIL_APPLY==="1")process.exit(9);
  fs.writeFileSync(e.FAKE_APPLIED,"applied");
} else process.exit(81);
`,
      );
      const environment = {
        PATH: `${bin}:${dirname(process.execPath)}`,
        FAKE_STORAGE: join(root, "storage"),
        FAKE_GCLOUD_CALLS: join(root, "gcloud-calls"),
        FAKE_TOFU_CALLS: join(root, "tofu-calls"),
        FAKE_APPLIED: join(root, "applied"),
      };
      const options = {
        bucket: "private-bucket",
        repositoryId: "123",
        runId: "456",
        attempt: "1",
        scratchDirectory: root,
        summaryFile: join(root, "summary"),
        planReference: "456/1/42",
      };
      const planFile = join(root, "saved-plan/plan.tfplan");
      const invoke = (
        phase: "plan" | "apply",
        extra: NodeJS.ProcessEnv = {},
        custom?: Action,
      ) => {
        const execute = processRunner({ ...environment, ...extra });
        const action: Action =
          custom ??
          (async ({ planFile, logFile, signal }) => {
            await execute(
              "tofu",
              [
                `-chdir=${tfDirectory ?? "tf/infrastructure"}`,
                "init",
                "-input=false",
                "-lockfile=readonly",
                "-backend-config=bucket=private-bucket",
                "-backend-config=prefix=repository/prod",
              ],
              { logFile, append: true, signal },
            );
            await execute(
              "tofu",
              phase === "plan"
                ? [
                    `-chdir=${tfDirectory ?? "tf/infrastructure"}`,
                    "plan",
                    "-input=false",
                    "-no-color",
                    `-out=${planFile}`,
                  ]
                : [
                    `-chdir=${tfDirectory ?? "tf/infrastructure"}`,
                    "apply",
                    "-input=false",
                    planFile,
                  ],
              { logFile, append: true, signal },
            );
          });
        return phase === "plan"
          ? plan(options, action, execute)
          : apply(options, action, execute);
      };
      await expect(
        invoke("plan", { FAKE_FAIL_PLAN: "1" }),
      ).rejects.toMatchObject({ exitCode: 7 });
      expect(
        readFileSync(join(environment.FAKE_STORAGE, "plan.log"), "utf8"),
      ).toContain("provider-private-diagnostic");
      expect(existsSync(planFile)).toBe(false);
      expect(await invoke("plan")).toBe("456/1/42");
      expect(readFileSync(options.summaryFile, "utf8")).toContain("456/1/42");
      expect(
        readFileSync(
          join(environment.FAKE_STORAGE, "saved-plan/plan.tfplan"),
          "utf8",
        ),
      ).toBe("reviewed saved bytes");
      expect(existsSync(planFile)).toBe(false);
      const beforeInvalid = readFileSync(environment.FAKE_GCLOUD_CALLS, "utf8");
      await expect(
        apply(
          { ...options, planReference: "bad" },
          async () => {
            throw new Error("must not execute");
          },
          processRunner(environment),
        ),
      ).rejects.toThrow("reviewed run/attempt/generation");
      expect(readFileSync(environment.FAKE_GCLOUD_CALLS, "utf8")).toBe(
        beforeInvalid,
      );
      await expect(
        invoke("apply", { FAKE_FAIL_APPLY: "1" }),
      ).rejects.toMatchObject({ exitCode: 9 });
      expect(
        readFileSync(join(environment.FAKE_STORAGE, "apply.log"), "utf8"),
      ).toContain("provider-private-diagnostic");
      expect(existsSync(planFile)).toBe(false);
      expect(existsSync(environment.FAKE_APPLIED)).toBe(false);
      await invoke("apply");
      expect(existsSync(environment.FAKE_APPLIED)).toBe(true);
      expect(existsSync(planFile)).toBe(false);
      expect(readFileSync(environment.FAKE_GCLOUD_CALLS, "utf8")).toContain(
        "plan.tfplan#42",
      );
      const calls = readFileSync(environment.FAKE_TOFU_CALLS, "utf8");
      expect(calls.match(/ plan /g)).toHaveLength(2);
      expect(calls.match(/ apply /g)).toHaveLength(2);
      for (const call of calls.trim().split("\n"))
        expect(call).toMatch(
          new RegExp(
            `^-chdir=${tfDirectory ?? "tf/infrastructure"} (init|plan|apply) `,
          ),
        );
      const custom =
        (phase: "plan" | "apply", fail = false): Action =>
        async ({ planFile, logFile }) => {
          appendFileSync(logFile, "provider-private-diagnostic\n");
          if (fail) throw new CommandFailure(11, "caller failed");
          if (phase === "plan") writeFileSync(planFile, "reviewed saved bytes");
          else
            expect(readFileSync(planFile, "utf8")).toBe("reviewed saved bytes");
        };
      await expect(
        invoke("plan", {}, custom("plan", true)),
      ).rejects.toMatchObject({ exitCode: 11 });
      expect(existsSync(planFile)).toBe(false);
      await invoke("plan", {}, custom("plan"));
      await expect(
        invoke("apply", {}, custom("apply", true)),
      ).rejects.toMatchObject({ exitCode: 11 });
      expect(existsSync(planFile)).toBe(false);
      await invoke("apply", {}, custom("apply"));
      expect(existsSync(planFile)).toBe(false);
      expect(readFileSync(environment.FAKE_TOFU_CALLS, "utf8")).toBe(calls);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it.each(["env", "flag"])(
  "CLI isolates provider inputs and resolves the %s credential internally",
  (source) => {
    const root = mkdtempSync(join(tmpdir(), "factory-workflow-cli-"));
    try {
      const code = `const fs=require('node:fs');fs.appendFileSync(process.argv[2],JSON.stringify({args:process.argv.slice(3),env:process.env})+'\\n');fs.writeFileSync(process.argv[3],'saved');`;
      const command = join(root, "caller.cjs");
      writeFileSync(command, code);
      const log = join(root, "observed");
      // No real gcloud command is reachable. Its final upload intentionally fails after the caller probe.
      const bin = join(root, "bin");
      mkdirSync(bin);
      writeFileSync(
        join(bin, "gcloud"),
        `#!${process.execPath}\nrequire("node:fs").writeFileSync(require("node:path").join(process.env.HOME,"storage-env"),JSON.stringify(process.env));process.exit(1);\n`,
      );
      chmodSync(join(bin, "gcloud"), 0o755);
      writeFileSync(
        join(bin, "tofu"),
        `#!${process.execPath}
const fs=require("node:fs"),args=process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({args,env:process.env})+"\\n");
const output=args.find(arg=>arg.startsWith("-out="));
if(output)fs.writeFileSync(output.slice(5),"saved");
`,
      );
      chmodSync(join(bin, "tofu"), 0o755);
      const result = spawnSync(
        process.execPath,
        [
          "--import",
          "tsx",
          new URL("../../../apps/github/cli.ts", import.meta.url).pathname,
          "plan",
          "--tf-layer",
          "infrastructure",
          "--gcp-tf-state-bucket",
          "private-bucket",
          "--gcp-wif-pool",
          "approved-pool",
          ...(source === "flag"
            ? ["--gh-repo-token", "fixture-credential"]
            : []),
          ...(source === "env"
            ? ["--", process.execPath, command, log, "{plan}"]
            : []),
        ],
        {
          encoding: "utf8",
          env: {
            PATH: bin,
            HOME: root,
            TF_VAR_unapproved: "must-not-leak",
            TF_BACKEND_PREFIX: "must-not-leak",
            GH_REPO_TOKEN:
              source === "env" ? "fixture-credential" : "overridden-credential",
            GITHUB_TOKEN: "must-not-leak",
            REST_API_BEARER: "must-not-leak",
            HINDSIGHT_API_TOKEN: "fixture-hindsight-credential",
            TF_VAR_hindsight_api_token: "must-not-leak",
            GCP_TF_STATE_BUCKET: "ignored-ambient-bucket",
            GCP_WIF_POOL: "ignored-ambient-pool",
            PROJECT_OWNERS: '[{"gh_username":"approved"}]',
            PROJECT_MEMBERS: "[]",
            GITHUB_REPOSITORY: "example/repository",
            GITHUB_REPOSITORY_ID: "123",
            GITHUB_RUN_ID: "456",
            GITHUB_RUN_ATTEMPT: "1",
            GITHUB_STEP_SUMMARY: join(root, "summary"),
            RUNNER_TEMP: root,
          },
        },
      );
      expect(result.status).not.toBe(0);
      expect(result.stdout + result.stderr).not.toContain("fixture-credential");
      const calls = readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      const observed = calls.at(-1);
      const planFile = join(root, "saved-plan/plan.tfplan");
      if (source === "env") expect(observed.args).toEqual([planFile]);
      else {
        expect(calls.map((call) => call.args)).toEqual([
          [
            "-chdir=tf/infrastructure",
            "init",
            "-input=false",
            "-lockfile=readonly",
            "-backend-config=bucket=private-bucket",
            "-backend-config=prefix=factory/prod/infrastructure",
          ],
          [
            "-chdir=tf/infrastructure",
            "plan",
            "-input=false",
            "-no-color",
            `-out=${planFile}`,
          ],
        ]);
      }
      expect(observed.env.TF_VAR_unapproved).toBeUndefined();
      expect(observed.env.TF_BACKEND_PREFIX).toBeUndefined();
      expect(observed.env.TF_PLAN_FILE).toBeUndefined();
      expect(observed.env.TF_VAR_project_owners).toBeUndefined();
      expect(observed.env.TF_VAR_project_members).toBeUndefined();
      expect(observed.env.TF_VAR_gcp_wif_pool).toBe("approved-pool");
      expect(observed.env.GITHUB_TOKEN).toBe("fixture-credential");
      expect(observed.env.REST_API_BEARER).toBe("fixture-credential");
      expect(observed.env.TF_VAR_hindsight_api_token).toBe(
        "fixture-hindsight-credential",
      );
      expect(observed.env.HINDSIGHT_API_TOKEN).toBeUndefined();
      expect(result.stdout + result.stderr).not.toContain(
        "fixture-hindsight-credential",
      );
      expect(observed.env.GH_REPO).toBe("example/repository");
      const storage = JSON.parse(
        readFileSync(join(root, "storage-env"), "utf8"),
      );
      expect(storage.GH_REPO_TOKEN).toBeUndefined();
      expect(storage.GITHUB_TOKEN).toBeUndefined();
      expect(storage.REST_API_BEARER).toBeUndefined();
      expect(storage.HINDSIGHT_API_TOKEN).toBeUndefined();
      expect(storage.TF_VAR_hindsight_api_token).toBeUndefined();
      expect(existsSync(join(root, "saved-plan"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it("cancellation waits for process close and terminates owned wrapper descendants", async () => {
  const root = mkdtempSync(join(tmpdir(), "factory-workflow-cancel-"));
  try {
    const ready = join(root, "ready"),
      closed = join(root, "closed"),
      late = join(root, "late");
    const grandchild = join(root, "grandchild.cjs");
    writeFileSync(
      grandchild,
      `const fs=require("node:fs");process.on("SIGTERM",()=>{});setTimeout(()=>fs.writeFileSync(${JSON.stringify(late)},"escaped"),700);`,
    );
    const child = join(root, "child.cjs");
    writeFileSync(
      child,
      `const fs=require("node:fs"),{spawn}=require("node:child_process");process.on("SIGTERM",()=>setTimeout(()=>{fs.writeFileSync(${JSON.stringify(closed)},"closed");process.exit(7)},250));spawn(process.execPath,[${JSON.stringify(grandchild)}],{stdio:"ignore"});fs.writeFileSync(${JSON.stringify(ready)},"ready");setInterval(()=>{},1000);`,
    );
    const abort = new AbortController();
    let settled = false;
    const running = processRunner({ PATH: dirname(process.execPath) })(
      process.execPath,
      [child],
      { signal: abort.signal, logFile: join(root, "private.log") },
    ).catch((error) => {
      settled = true;
      return error;
    });
    for (let i = 0; i < 100 && !existsSync(ready); i++) await delay(10);
    expect(existsSync(ready)).toBe(true);
    abort.abort();
    await delay(75);
    expect(settled).toBe(false);
    expect(existsSync(closed)).toBe(false);
    expect(await running).toMatchObject({ exitCode: 7 });
    expect(readFileSync(closed, "utf8")).toBe("closed");
    await delay(600);
    expect(existsSync(late)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("rejects preexisting scratch and dangling plan links without touching unowned contents", async () => {
  const root = mkdtempSync(join(tmpdir(), "factory-workflow-scratch-"));
  try {
    const directory = join(root, "saved-plan"),
      outside = join(root, "outside"),
      marker = join(directory, "user-data");
    mkdirSync(directory);
    writeFileSync(marker, "keep");
    symlinkSync(outside, join(directory, "plan.tfplan"));
    const options = {
      bucket: "private-bucket",
      repositoryId: "123",
      runId: "456",
      attempt: "1",
      scratchDirectory: root,
      summaryFile: join(root, "summary"),
    };
    let actionRan = false;
    const calls: string[][] = [];
    const execute = async (_program: string, args: readonly string[]) => {
      calls.push([...args]);
      return "42";
    };
    await expect(
      plan(
        options,
        async ({ planFile }) => {
          actionRan = true;
          writeFileSync(planFile, "must not write");
        },
        execute,
      ),
    ).rejects.toThrow("scratch path already exists");
    expect(actionRan).toBe(false);
    expect(calls).toEqual([]);
    expect(existsSync(outside)).toBe(false);
    expect(readFileSync(marker, "utf8")).toBe("keep");
    expect(lstatSync(join(directory, "plan.tfplan")).isSymbolicLink()).toBe(
      true,
    );
    rmSync(directory, { recursive: true });
    writeFileSync(outside, "unrelated bytes");
    await expect(
      plan(
        options,
        async ({ planFile }) => symlinkSync(outside, planFile),
        execute,
      ),
    ).rejects.toThrow("regular saved plan");
    expect(calls.some((args) => args.includes("--recursive"))).toBe(false);
    expect(readFileSync(outside, "utf8")).toBe("unrelated bytes");
    expect(existsSync(directory)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
