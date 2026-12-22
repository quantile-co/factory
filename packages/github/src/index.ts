import { spawn } from "node:child_process";
import {
  appendFileSync,
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { constants, tmpdir, uptime } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { build } from "#build.ts";
import {
  collectNix,
  locations,
  report,
  startTurboProxy,
  type TurboCache,
  type TurboProxy,
} from "#cache.ts";
import { syncCodeQuality } from "#github.ts";
import { namespace } from "#namespace.ts";
import { writeUnsigned } from "#sign.ts";

export { type BuildOptions, build, type Daemon } from "#build.ts";
export { syncCodeQuality } from "#github.ts";

/** Namespace's two artifact areas: any job writes `unsigned`, only Sign writes `signed`. */
export type Area = "unsigned" | "signed";
/**
 * What jobs need from the runner provider. namespace.ts implements it for
 * Namespace; another provider would implement the same interface.
 */
export interface Runner {
  /** Copy `path` in `area` to `file`; false if there is no such blob. */
  readonly download: (area: Area, path: string, file: string) => boolean;
  /** Store `file` at `path` in `area`, deleted after `expires`, such as 24h. */
  readonly upload: (
    area: Area,
    path: string,
    file: string,
    expires?: string,
  ) => void;
  /** A short-lived token for the provider's Turbo cache. */
  readonly turbo: (duration: string) => TurboCache;
  /** Act with what `audience`'s trust relationship grants this job's OIDC token. */
  readonly login: (audience: string) => Promise<Runner>;
  /** A secret the provider stores, such as the cache signing key; needs login. */
  readonly reveal: (object: string) => string;
  /** Start a local proxy for the provider's Nix cache; returns its URL and stop. */
  readonly startNixCache: (
    directory: string,
    signal?: AbortSignal,
  ) => Promise<{ url: string; stop: () => Promise<void> }>;
  /** Upload NARs from `directory` and signed narinfos to the provider's Nix cache. */
  readonly pushNix: (
    directory: string,
    paths: readonly {
      readonly nar: string;
      readonly narinfo: string;
      readonly text: string;
    }[],
  ) => Promise<void>;
}

export interface Execution {
  readonly input?: string;
  /** Working directory; defaults to this process's. */
  readonly cwd?: string;
  readonly logFile?: string;
  readonly append?: boolean;
  readonly signal?: AbortSignal;
  /** Forward diagnostics to this process's stderr when there is no log file. */
  readonly inheritStderr?: boolean;
}
export type Execute = (
  program: string,
  args: readonly string[],
  execution?: Execution,
) => Promise<string>;
export class CommandFailure extends Error {
  readonly exitCode: number;

  constructor(exitCode: number, message: string) {
    super(message);
    this.exitCode = exitCode;
  }
}

// The caller supplies the process environment; commands inherit nothing else.
export function processRunner(environment: NodeJS.ProcessEnv): Execute {
  return async (program, args, options = {}) =>
    new Promise((resolve, reject) => {
      if (options.signal?.aborted === true) {
        reject(new CommandFailure(130, "Command cancelled"));
        return;
      }
      const fd =
        options.logFile === undefined
          ? undefined
          : openSync(
              options.logFile,
              options.append === true ? "a" : "w",
              0o600,
            );
      // A separate process group owns descendants of wrappers such as pnpm, too.
      const grouped = process.platform !== "win32";
      const child = spawn(program, [...args], {
        env: environment,
        cwd: options.cwd,
        detached: grouped,
        stdio: [
          options.input === undefined ? "ignore" : "pipe",
          fd ?? "pipe",
          fd ?? (options.inheritStderr === true ? "inherit" : "pipe"),
        ],
      });
      let cancelled = false;
      let failedToSpawn = false;
      let failedToWriteInput = false;
      let killTimer: ReturnType<typeof setTimeout> | undefined;
      const terminate = (signal: NodeJS.Signals) => {
        if (child.pid === undefined) return;
        try {
          if (grouped) process.kill(-child.pid, signal);
          else child.kill(signal);
        } catch (error) {
          // process.kill throws only Node system errors, which carry a code.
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
      // Diagnostics from unlogged commands are deliberately not forwarded.
      child.stderr?.resume();
      child.stdin?.on("error", () => {
        failedToWriteInput = true;
      });
      if (options.input !== undefined) child.stdin?.end(options.input);
      // Spawn/abort errors must not settle the command before the process closes.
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

// Tasks run repository code, so they never get the job's OIDC request.
function taskEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const result = { ...env };
  delete result.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  delete result.ACTIONS_ID_TOKEN_REQUEST_URL;
  delete result.QUANTILE_FACTORY_NIX_CACHE;
  return result;
}

// Tasks reach the Turbo cache only through a local proxy that holds the
// runner-issued token and accepts only artifacts main's Sign job signed. On
// main, Turbo's uploads stay in the unsigned directory for Sign; without the
// public key, Turbo stays local.
async function turboCache(
  runner: Runner,
  env: NodeJS.ProcessEnv,
): Promise<{ env: NodeJS.ProcessEnv; proxy?: TurboProxy }> {
  const publicKey = env.QUANTILE_FACTORY_PUBLIC_KEY?.trim() ?? "";
  if (publicKey === "") return { env: { TURBO_CACHE: "local:rw" } };
  const cache = runner.turbo("2h");
  if (env.GITHUB_ACTIONS === "true") console.log(`::add-mask::${cache.token}`);
  const unsigned = env.QUANTILE_FACTORY_UNSIGNED_DIR ?? "";
  const proxy = await startTurboProxy(
    cache,
    publicKey,
    unsigned === "" ? "" : join(unsigned, "turbo"),
  );
  return {
    proxy,
    env: {
      TURBO_API: proxy.url,
      TURBO_TEAM: cache.team,
      TURBO_TOKEN: "local-proxy",
      // On main, a job reads only the remote cache, whose artifacts the proxy
      // verifies; the local cache on the shared volume is unverified.
      TURBO_CACHE: unsigned === "" ? "local:rw,remote:r" : "local:w,remote:rw",
    },
  };
}

/**
 * Run a Check, Test or Build task with the Turbo cache, and for private
 * repositories the Namespace Nix cache. Code jobs hold no OIDC token: on
 * main they pack what they built and what they used from each cache into
 * one unsigned file and pass its SHA-256 to their Sign job.
 */
export async function withNixCache<T>(
  task: (environment: NodeJS.ProcessEnv) => Promise<T>,
  environment: NodeJS.ProcessEnv = process.env,
  signal?: AbortSignal,
  runner?: Runner,
): Promise<T> {
  const env = { ...environment };
  const provider = env.QUANTILE_FACTORY_NIX_CACHE ?? "";
  if (provider !== "cachix" && provider !== "namespace")
    return task(taskEnvironment(env));
  const unsigned = env.QUANTILE_FACTORY_UNSIGNED_DIR ?? "";
  // On main, Turbo records each task's hash for the report.
  if (unsigned !== "") env.TURBO_RUN_SUMMARY = "true";
  // Each job runs on a fresh VM, so collect what was registered since it
  // booted, including the dev shell. Paths on the shared volume were
  // registered by earlier jobs, possibly branch jobs, and are never collected.
  const since = Math.floor(Date.now() / 1000 - uptime());
  const work = mkdtempSync(
    join(env.RUNNER_TEMP ?? tmpdir(), "quantile-factory-"),
  );
  const provided = runner ?? namespace(env, work);
  let nix: { url: string; stop: () => Promise<void> } | undefined;
  let turbo: TurboProxy | undefined;
  try {
    // Public repositories read Nix from Cachix; private ones also read the
    // Namespace Nix cache, which holds only paths Sign signed.
    if (provider === "namespace") {
      const publicKey = (env.QUANTILE_FACTORY_PUBLIC_KEY ?? "").trim();
      if (!/^[\w.-]+:[A-Za-z0-9+/=]+$/.test(publicKey))
        throw new Error("Invalid cache public key");
      nix = await provided.startNixCache(join(work, "nixcache"), signal);
      env.NIX_CONFIG = `${env.NIX_CONFIG ?? ""}\nextra-substituters = ${nix.url}\nextra-trusted-public-keys = ${publicKey}\nrequire-sigs = true`;
    }
    const cache = await turboCache(provided, env);
    turbo = cache.proxy;
    const result = await task({ ...taskEnvironment(env), ...cache.env });
    if (unsigned !== "") {
      mkdirSync(unsigned, { recursive: true });
      const count = await collectNix(
        join(unsigned, "nix"),
        since,
        env.GITHUB_REPOSITORY_OWNER ?? "",
        processRunner(taskEnvironment(env)),
        signal,
      );
      // What this run used from each cache, for Sign to sign into the list.
      writeFileSync(
        join(unsigned, "report.json"),
        JSON.stringify(report(locations(env, process.cwd()))),
      );
      const sha256 = writeUnsigned(provided, env, unsigned, work);
      const output = env.GITHUB_OUTPUT ?? "";
      if (output === "") throw new Error("Missing GITHUB_OUTPUT");
      appendFileSync(output, `unsigned=${sha256}\n`);
      console.log(
        `Handed ${count} unsigned Nix paths to the Sign job (sha256 ${sha256}).`,
      );
    }
    return result;
  } finally {
    await turbo?.close();
    await nix?.stop();
    rmSync(work, { recursive: true, force: true });
  }
}

// Runs `pnpm run <task>` with the task environment; fails with its exit code.
async function runTask(
  task: string,
  environment: Readonly<NodeJS.ProcessEnv>,
  signal: AbortSignal,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn("pnpm", ["run", task], {
      env: environment,
      stdio: "inherit",
      signal,
    });
    let failure: Error | undefined;
    child.on("error", (error) => {
      failure = error;
    });
    child.on("close", (code) => {
      if (code === 0 && failure === undefined) resolve();
      else reject(failure ?? new CommandFailure(code ?? 1, `${task} failed`));
    });
  });
}

const usage = `Usage: factory-github <command>

Repository tasks for the approved workflows, with the workflow caches.

  check                     pnpm run check
  test                      pnpm run test; Test runs the checks first
  build [--npm <directory>] [--daemon <name>=<installable>]...
                            test, then pack the npm package and build daemon
                            images for the Push jobs
  code-quality              track open Code Quality findings in one issue`;

/** The factory-github command: `check`, `test`, `build` and `code-quality`. */
async function main(
  args: readonly string[],
  signal: AbortSignal,
): Promise<void> {
  const { positionals, values } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      npm: { type: "string" },
      daemon: { type: "string", multiple: true, default: [] },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command = "", ...rest] = positionals;
  if (values.help === true) {
    console.log(usage);
    return;
  }
  if (
    rest.length > 0 ||
    (command !== "build" &&
      (values.npm !== undefined || values.daemon.length > 0))
  )
    throw new Error(usage);
  if (command === "code-quality") {
    const result = await syncCodeQuality({
      repository: process.env.GITHUB_REPOSITORY ?? "",
      token: process.env.GH_TOKEN ?? "",
      apiUrl: process.env.GITHUB_API_URL,
      serverUrl: process.env.GITHUB_SERVER_URL,
    });
    console.log(`Code Quality tracking issue: ${result}`);
  } else if (command === "check" || command === "test")
    await withNixCache(
      async (environment) => runTask(command, environment, signal),
      process.env,
      signal,
    );
  // Build runs the tests, then writes what the Push jobs push. It holds no
  // OIDC token: on main the output goes into the unsigned file Sign checks,
  // signs and hands to the Push jobs; elsewhere it stays in dist/build.
  else if (command === "build")
    await withNixCache(
      async (environment) => {
        await runTask("test", environment, signal);
        const execute = processRunner(environment);
        const root = await execute("git", ["rev-parse", "--show-toplevel"]);
        const unsigned = process.env.QUANTILE_FACTORY_UNSIGNED_DIR ?? "";
        await build(
          {
            root,
            output: unsigned === "" ? `${root}/dist/build` : `${unsigned}/push`,
            npm: values.npm,
            daemons: values.daemon.map((value) => {
              const [name = "", installable = ""] = value.split(/=(.*)/s);
              return { name, installable };
            }),
            signal,
          },
          execute,
        );
      },
      process.env,
      signal,
    );
  else throw new Error(usage);
}

if (import.meta.main) {
  const abort = new AbortController();
  for (const name of ["SIGINT", "SIGTERM"] as const)
    process.once(name, () => abort.abort());
  try {
    await main(process.argv.slice(2), abort.signal);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = abort.signal.aborted
      ? 130
      : error instanceof CommandFailure
        ? error.exitCode
        : 1;
  }
}
