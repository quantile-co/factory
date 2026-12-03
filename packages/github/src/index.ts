import { spawn } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  closeSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { constants } from "node:os";
import { isAbsolute, join } from "node:path";
import { createTracing, withSpan } from "@quantile-co/factory-otel";

/** One provider per Actions CLI process; normal local invocations stay uninstrumented. */
export async function withWorkflowTrace<T>(
  service: string,
  task: () => Promise<T>,
): Promise<T> {
  const {
    GITHUB_ACTIONS,
    GITHUB_REPOSITORY_ID,
    GITHUB_RUN_ID,
    GITHUB_RUN_ATTEMPT,
  } = process.env;
  if (
    GITHUB_ACTIONS !== "true" ||
    GITHUB_REPOSITORY_ID === undefined ||
    GITHUB_RUN_ID === undefined ||
    GITHUB_RUN_ATTEMPT === undefined ||
    ![GITHUB_REPOSITORY_ID, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT].every((id) =>
      /^[1-9][0-9]{0,19}$/.test(id),
    )
  )
    return task();
  let provider: ReturnType<typeof createTracing>;
  try {
    provider = createTracing(service, {
      "github.repository.id": GITHUB_REPOSITORY_ID,
      "github.workflow.run.id": GITHUB_RUN_ID,
      "github.workflow.run.attempt": GITHUB_RUN_ATTEMPT,
      ...(/^[a-zA-Z_][a-zA-Z0-9_-]{0,99}$/.test(
        process.env.GITHUB_JOB ?? "",
      ) && { "github.job": process.env.GITHUB_JOB }),
    });
    provider.register({ propagator: null });
  } catch {
    return task();
  }
  try {
    return await withSpan(service, task);
  } finally {
    await provider.shutdown().catch(() => {});
  }
}

export interface Execution {
  input?: string;
  logFile?: string;
  append?: boolean;
  signal?: AbortSignal;
}
export type Execute = (
  program: string,
  args: readonly string[],
  execution?: Execution,
) => Promise<string>;
export interface ActionInput {
  planFile: string;
  logFile: string;
  signal?: AbortSignal;
}
export type Action = (input: ActionInput) => Promise<void>;
export interface TransportOptions {
  bucket: string;
  repositoryId: string;
  runId: string;
  attempt: string;
  scratchDirectory: string;
  signal?: AbortSignal;
}
export class CommandFailure extends Error {
  readonly exitCode: number;

  constructor(exitCode: number, message: string) {
    super(message);
    this.exitCode = exitCode;
  }
}

// The caller supplies the process environment. Transport never reads GitHub or TF variables.
export function processRunner(environment: NodeJS.ProcessEnv): Execute {
  return (program, args, options = {}) =>
    new Promise((resolve, reject) => {
      if (options.signal?.aborted === true) {
        reject(new CommandFailure(130, "Command cancelled"));
        return;
      }
      const logFile = options.logFile ?? "";
      const fd =
        logFile === ""
          ? undefined
          : openSync(logFile, options.append === true ? "a" : "w", 0o600);
      // A separate process group owns descendants of wrappers such as pnpm, too.
      const grouped = process.platform !== "win32";
      const child = spawn(program, [...args], {
        env: environment,
        detached: grouped,
        stdio: [
          options.input === undefined ? "ignore" : "pipe",
          fd ?? "pipe",
          fd ?? "pipe",
        ],
      });
      let cancelled = false;
      let failedToSpawn = false;
      let failedToWriteInput = false;
      let killTimer: ReturnType<typeof setTimeout> | undefined;
      const terminate = (signal: NodeJS.Signals) => {
        if (child.pid === undefined || child.pid === 0) return;
        try {
          if (grouped) process.kill(-child.pid, signal);
          else child.kill(signal);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
        }
      };
      const cancel = () => {
        cancelled = true;
        terminate("SIGTERM");
        killTimer = setTimeout(() => terminate("SIGKILL"), 5_000);
        killTimer.unref();
      };
      options.signal?.addEventListener("abort", cancel, { once: true });
      const output: Buffer[] = [];
      child.stdout?.on("data", (data: Buffer) => output.push(data));
      // Diagnostics from unlogged storage commands are deliberately not forwarded.
      child.stderr?.resume();
      child.stdin?.on("error", () => {
        failedToWriteInput = true;
      });
      if (options.input !== undefined) child.stdin?.end(options.input);
      // Spawn/abort errors must not settle transport before the process closes.
      child.on("error", () => {
        failedToSpawn = true;
      });
      child.on("close", (code, signal) => {
        options.signal?.removeEventListener("abort", cancel);
        if (killTimer) clearTimeout(killTimer);
        if (cancelled) terminate("SIGKILL");
        if (fd !== undefined) closeSync(fd);
        const status =
          code !== null && code > 0
            ? code
            : signal
              ? 128 + constants.signals[signal]
              : cancelled
                ? 130
                : failedToSpawn || failedToWriteInput
                  ? 1
                  : 0;
        if (status === 0)
          resolve(Buffer.concat(output).toString("utf8").trim());
        else {
          const command =
            program === "skopeo" && (args[0] === "login" || args[0] === "copy")
              ? `skopeo ${args[0]}`
              : program;
          reject(
            new CommandFailure(
              status,
              cancelled ? "Command cancelled" : `${command} failed`,
            ),
          );
        }
      });
    });
}

export interface ImageBuildOptions {
  bucket: string;
  project: string;
  repositoryId: string;
  runId: string;
  attempt: string;
  source: string;
  repository: string;
  installable: string;
  directory: string;
  layer?: string;
  signal?: AbortSignal;
}

// Build and publication use separate runners so registry credentials never enter Nix.
export async function buildImage(
  options: ImageBuildOptions,
  build: Execute,
  execute: Execute,
): Promise<{ reference: string; image: string }> {
  const { project, repository, runId, attempt, directory, signal } = options;
  const image = await withSpan("image.build", () =>
    build(
      "nix",
      ["build", options.installable, "--no-link", "--print-out-paths"],
      { signal },
    ),
  );
  if (!/^\/nix\/store\/[^\s]+$/.test(image))
    throw new Error("Expected one Nix image output");
  const token = await execute(
    "gcloud",
    ["auth", "print-access-token", `--project=${project}`, "--quiet"],
    { signal },
  );
  const digest = await withSpan("image.publish", async () => {
    const authfile = join(directory, "auth.json");
    const digestfile = join(directory, "digest");

    await execute(
      "skopeo",
      [
        "login",
        "--authfile",
        authfile,
        "--username",
        "oauth2accesstoken",
        "--password-stdin",
        repository.slice(0, repository.indexOf("/")),
      ],
      { signal, input: token },
    );
    chmodSync(authfile, 0o600);
    await execute(
      "skopeo",
      [
        "copy",
        "--authfile",
        authfile,
        "--digestfile",
        digestfile,
        `docker-archive:${image}`,
        `docker://${repository}:${runId}-${attempt}`,
      ],
      { signal },
    );
    const digest = readFileSync(digestfile, "utf8").trim();
    if (!/^sha256:[0-9a-f]{64}$/.test(digest))
      throw new Error("Invalid published image digest");
    return digest;
  });
  const imageReference = `${repository}@${digest}`;
  const reference = await withSpan("image.receipt", () =>
    publishBuild({ ...options, image: imageReference }, token),
  );
  return { reference, image: imageReference };
}

async function publishBuild(
  options: Omit<ImageBuildOptions, "repository" | "installable"> & {
    image: string;
  },
  token: string,
): Promise<string> {
  if (
    !/^[a-z0-9][a-z0-9._-]*$/.test(options.bucket) ||
    ![options.repositoryId, options.runId, options.attempt].every((value) =>
      /^[1-9][0-9]*$/.test(value),
    )
  )
    throw new Error("Invalid build storage identity");
  const url = new URL(
    `https://storage.googleapis.com/upload/storage/v1/b/${options.bucket}/o`,
  );
  url.search = new URLSearchParams({
    uploadType: "media",
    name: `builds/${options.repositoryId}/${options.runId}/${options.attempt}/build.json`,
    ifGenerationMatch: "0",
    fields: "generation",
  }).toString();
  const response = await fetch(url, {
    method: "POST",
    redirect: "error",
    signal: options.signal,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      ...(options.layer === undefined ? {} : { layer: options.layer }),
      repositoryId: options.repositoryId,
      runId: options.runId,
      attempt: options.attempt,
      source: options.source,
      image: options.image,
    }),
  });
  if (!response.ok)
    throw new Error(`Build receipt upload failed (HTTP ${response.status})`);
  const { generation } = await response.json();
  if (typeof generation !== "string" || !/^[1-9][0-9]*$/.test(generation))
    throw new Error("Invalid build generation");
  return `${options.runId}/${options.attempt}/${generation}`;
}

export async function publishNixCache(
  options: {
    scratchDirectory: string;
    privateKey: string;
    publicKey: string;
    signal?: AbortSignal;
  },
  execute: Execute,
): Promise<void> {
  if (!isAbsolute(options.scratchDirectory))
    throw new Error("Runner scratch directory must be absolute");
  if (!options.privateKey.trim() || !options.publicKey.trim())
    throw new Error("Missing Nix cache signing keys");
  const publicKey = await execute("nix", ["key", "convert-secret-to-public"], {
    input: `${options.privateKey.trim()}\n`,
    signal: options.signal,
  });
  if (publicKey.trim() !== options.publicKey.trim())
    throw new Error("Nix cache signing keys do not match");
  // Include volume restores, not only paths created during the current job.
  const paths = await execute("nix", ["path-info", "--all"], {
    signal: options.signal,
  });
  if (!paths) return;
  const directory = mkdtempSync(join(options.scratchDirectory, "nix-cache-"));
  try {
    const keyFile = join(directory, "secret.key");
    writeFileSync(keyFile, `${options.privateKey.trim()}\n`, {
      mode: 0o600,
      flag: "wx",
    });
    const destination = new URL("http://127.0.0.1:18765");
    destination.searchParams.set("secret-key", keyFile);
    await execute("nix", ["copy", "--stdin", "--to", destination.href], {
      input: `${paths}\n`,
      signal: options.signal,
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function validate(options: TransportOptions) {
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(options.bucket))
    throw new Error("Invalid state bucket");
  for (const value of [options.repositoryId, options.runId, options.attempt]) {
    if (!/^[1-9][0-9]*$/.test(value))
      throw new Error("Invalid repository/run/attempt ID");
  }
  if (!isAbsolute(options.scratchDirectory))
    throw new Error("Runner scratch directory must be absolute");
}
function privatePaths(options: TransportOptions, phase: string) {
  const directory = join(options.scratchDirectory, "saved-plan");
  // Atomic ownership: never reuse, chmod, upload or remove somebody else's path.
  try {
    mkdirSync(directory, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new Error("Private scratch path already exists");
    throw error;
  }
  const planFile = join(directory, "plan.tfplan");
  const logFile = join(directory, `${phase}.log`);
  try {
    closeSync(openSync(logFile, "wx", 0o600));
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
  return { directory, planFile, logFile };
}
function requirePlan(path: string) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info?.isFile() !== true || info.size === 0)
    throw new Error("No regular saved plan produced");
  chmodSync(path, 0o600);
}
function base(options: TransportOptions) {
  return `gs://${options.bucket}/plans/${options.repositoryId}`;
}
async function failureLog(
  execute: Execute,
  logFile: string,
  destination: string,
) {
  try {
    await execute(
      "gcloud",
      [
        "storage",
        "cp",
        logFile,
        destination,
        "--if-generation-match=0",
        "--quiet",
      ],
      { signal: AbortSignal.timeout(10_000) },
    );
  } catch {
    /* Failure-log upload must not replace the original failure/cancellation. */
  }
}

export async function plan(
  options: TransportOptions & { summaryFile: string },
  action: Action,
  execute: Execute,
): Promise<string> {
  validate(options);
  if (!isAbsolute(options.summaryFile))
    throw new Error("Step summary path must be absolute");
  const paths = privatePaths(options, "plan");
  const destination = `${base(options)}/${options.runId}/${options.attempt}`;
  try {
    await withSpan("plan.execute", () =>
      action({ ...paths, signal: options.signal }),
    );
    requirePlan(paths.planFile);
    const generation = await withSpan("plan.upload", async () => {
      await execute(
        "gcloud",
        [
          "storage",
          "cp",
          "--recursive",
          paths.directory,
          `${destination}/`,
          "--if-generation-match=0",
          "--quiet",
        ],
        { signal: options.signal },
      );
      const generation = await execute(
        "gcloud",
        [
          "storage",
          "objects",
          "describe",
          `${destination}/saved-plan/plan.tfplan`,
          "--raw",
          "--format=value(generation)",
        ],
        { signal: options.signal },
      );
      if (!/^[1-9][0-9]*$/.test(generation))
        throw new Error("Invalid saved-plan generation");
      return generation;
    });
    const reference = `${options.runId}/${options.attempt}/${generation}`;
    appendFileSync(options.summaryFile, `Plan reference: ${reference}\n`, {
      mode: 0o600,
    });
    return reference;
  } catch (error) {
    await failureLog(execute, paths.logFile, `${destination}/plan.log`);
    throw error;
  } finally {
    rmSync(paths.directory, { recursive: true, force: true });
  }
}

export async function apply(
  options: TransportOptions & { planReference: string },
  action: Action,
  execute: Execute,
): Promise<void> {
  validate(options);
  const reference = /^([1-9][0-9]*)\/([1-9][0-9]*)\/([1-9][0-9]*)$/.exec(
    options.planReference,
  );
  if (!reference) throw new Error("Expected reviewed run/attempt/generation");
  const source = `${base(options)}/${reference[1]}/${reference[2]}/saved-plan/plan.tfplan#${reference[3]}`;
  const paths = privatePaths(options, "apply");
  try {
    await execute(
      "gcloud",
      ["storage", "cp", source, paths.planFile, "--quiet"],
      { logFile: paths.logFile, signal: options.signal },
    );
    requirePlan(paths.planFile);
    await action({ ...paths, signal: options.signal });
  } catch (error) {
    await failureLog(
      execute,
      paths.logFile,
      `${base(options)}/apply/${options.runId}/${options.attempt}/apply.log`,
    );
    throw error;
  } finally {
    rmSync(paths.directory, { recursive: true, force: true });
  }
}
