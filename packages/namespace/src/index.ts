import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  accessSync,
  appendFileSync,
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { uptime } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { startTurboProxy, type TurboProxy } from "./turbo.ts";
import { archivePath, published, writeArchive } from "./unsigned.ts";

type Environment = NodeJS.ProcessEnv;
interface Context {
  readonly env: Environment;
  readonly signal?: AbortSignal;
}
interface Proxy {
  readonly pid: number;
  readonly binary: string;
  readonly url: string;
}
interface State extends Proxy {
  readonly purpose: "factory-namespace/nixcache";
  readonly publicKey: string;
}

function childEnvironment(env: Environment): Environment {
  const result = { ...env };
  // Only the publisher may request the OIDC token that reveals the signing key.
  delete result.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  delete result.ACTIONS_ID_TOKEN_REQUEST_URL;
  delete result.NIX_CACHE_PROVIDER;
  return result;
}

async function run(
  program: string,
  args: readonly string[],
  context: Context,
  input?: string,
): Promise<string> {
  return new Promise((resolveOutput, reject) => {
    if (context.signal?.aborted === true) {
      reject(new Error("Namespace cache command cancelled"));
      return;
    }
    const grouped = process.platform !== "win32";
    const child = spawn(program, args, {
      env: childEnvironment(context.env),
      detached: grouped,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    const output: Buffer[] = [];
    let failed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const kill = (signal: NodeJS.Signals) => {
      if (child.pid === undefined) return;
      try {
        process.kill(grouped ? -child.pid : child.pid, signal);
      } catch (error) {
        // process.kill throws only Node system errors, which carry a code.
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    };
    const cancel = () => {
      kill("SIGTERM");
      timer = setTimeout(() => kill("SIGKILL"), 5_000);
      timer.unref();
    };
    context.signal?.addEventListener("abort", cancel, { once: true });
    child.stdout?.on("data", (value: Buffer) => output.push(value));
    child.stderr?.resume();
    child.on("error", () => {
      failed = true;
    });
    child.stdin?.on("error", () => {
      failed = true;
    });
    if (input !== undefined) child.stdin?.end(input);
    child.on("close", (code) => {
      context.signal?.removeEventListener("abort", cancel);
      if (timer) clearTimeout(timer);
      if (context.signal?.aborted === true) {
        kill("SIGKILL");
        reject(new Error("Namespace cache command cancelled"));
      } else if (failed || code !== 0) {
        // Native diagnostics may contain credentials; do not forward them to CI logs.
        reject(
          new Error(
            `${program} failed${code === null ? "" : ` (exit ${code})`}`,
          ),
        );
      } else resolveOutput(Buffer.concat(output).toString("utf8").trim());
    });
  });
}

function required(env: Environment, name: string): string {
  const value = env[name];
  if (value === undefined || value === "") throw new Error(`Missing ${name}`);
  return value;
}
function executable(env: Environment, name: string): string {
  for (const directory of (env.PATH ?? "").split(":")) {
    if (!directory) continue;
    const path = resolve(directory, name);
    try {
      accessSync(path, constants.X_OK);
      return realpathSync(path);
    } catch {
      /* Try the next directory. */
    }
  }
  throw new Error(`Missing ${name} executable`);
}
function regularFile(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isFile() === true;
}
async function ready(url: string): Promise<boolean> {
  try {
    const response = await fetch(`${url}/nix-cache-info`, {
      signal: AbortSignal.timeout(2_000),
    });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}
async function owned(proxy: Proxy, env: Environment): Promise<boolean> {
  if (
    !Number.isSafeInteger(proxy.pid) ||
    proxy.pid <= 1 ||
    !isAbsolute(proxy.binary)
  )
    return false;
  try {
    const command = await run(
      "ps",
      ["-ww", "-p", String(proxy.pid), "-o", "command="],
      { env },
    );
    const url = new URL(proxy.url);
    return ` ${command} `.includes(
      ` ${proxy.binary} -foreground -listen 127.0.0.1:${url.port || "80"} `,
    );
  } catch {
    return false;
  }
}
async function stop(proxy: Proxy, env: Environment): Promise<void> {
  if (!(await owned(proxy, env))) return;
  process.kill(proxy.pid, "SIGTERM");
  for (let i = 0; i < 30; i++) {
    if (!(await owned(proxy, env))) return;
    await delay(100);
  }
  if (await owned(proxy, env)) process.kill(proxy.pid, "SIGKILL");
}
async function start(
  directory: string,
  port: number,
  mode: "persist" | "local-only",
  context: Context,
): Promise<Proxy> {
  const binary = executable(context.env, "nixcache");
  const url = `http://127.0.0.1:${port}`;
  if (await ready(url))
    throw new Error(`Unmanaged proxy already listening at ${url}`);
  const persisted = context.env.NSC_CACHE_PATH ?? "";
  const cache =
    mode === "persist" && persisted !== ""
      ? join(persisted, "nixcache")
      : join(directory, "archives");
  const log = join(directory, "proxy.log");
  const fd = openSync(log, "a", 0o600);
  const child = spawn(
    binary,
    [
      "-foreground",
      "-listen",
      `127.0.0.1:${port}`,
      "-cache_dir",
      cache,
      `-cache-upstream=${mode}`,
    ],
    {
      env: childEnvironment(context.env),
      detached: true,
      stdio: ["ignore", fd, fd],
    },
  );
  try {
    await new Promise<void>((resolveSpawn, reject) => {
      child.once("spawn", resolveSpawn);
      child.once("error", () => reject(new Error("Unable to start nixcache")));
    });
  } finally {
    closeSync(fd);
  }
  child.unref();
  if (child.pid === undefined) throw new Error("No nixcache process ID");
  const proxy = { pid: child.pid, binary, url };
  try {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      context.signal?.throwIfAborted();
      if (!(await owned(proxy, context.env))) break;
      if (await ready(url)) return proxy;
      await delay(100, undefined, { signal: context.signal });
    }
    throw new Error(`Nix cache did not become ready; inspect ${log}`);
  } catch (error) {
    await stop(proxy, context.env);
    throw error;
  }
}

function state(
  env: Environment,
): { directory: string; record: State } | undefined {
  if (env.NIXCACHE_STATE === undefined || env.NIXCACHE_STATE === "")
    return undefined;
  const scratch = resolve(required(env, "RUNNER_TEMP"));
  const directory = resolve(env.NIXCACHE_STATE);
  if (
    !isAbsolute(env.NIXCACHE_STATE) ||
    dirname(directory) !== scratch ||
    !basename(directory).startsWith("namespace-nixcache-")
  )
    throw new Error("Invalid cache scratch path");
  if (!existsSync(directory)) return undefined;
  if (
    !lstatSync(directory).isDirectory() ||
    !regularFile(join(directory, "state.json"))
  )
    throw new Error("Cache scratch is not owned by this helper");
  // Asserted only to name the fields; the checks below validate each one.
  const record = JSON.parse(
    readFileSync(join(directory, "state.json"), "utf8"),
  ) as State;
  if (
    record.purpose !== "factory-namespace/nixcache" ||
    !Number.isSafeInteger(record.pid) ||
    record.pid < 0 ||
    typeof record.binary !== "string" ||
    !isAbsolute(record.binary) ||
    typeof record.url !== "string" ||
    !/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(record.url) ||
    typeof record.publicKey !== "string"
  )
    throw new Error("Invalid cache scratch record");
  return { directory, record };
}
async function ciStart(port: number, context: Context): Promise<void> {
  const scratch = required(context.env, "RUNNER_TEMP");
  const publicKey = required(context.env, "NIX_CACHE_PUBLIC_KEY").trim();
  if (!/^[\w.-]+:[A-Za-z0-9+/=]+$/.test(publicKey))
    throw new Error("Invalid cache public key");
  if (!isAbsolute(scratch)) throw new Error("Runner scratch must be absolute");
  const directory = mkdtempSync(join(scratch, "namespace-nixcache-"));
  let record: State = {
    purpose: "factory-namespace/nixcache",
    pid: 0,
    binary: executable(context.env, "nixcache"),
    url: `http://127.0.0.1:${port}`,
    publicKey,
  };
  try {
    writeFileSync(join(directory, "state.json"), JSON.stringify(record), {
      mode: 0o600,
      flag: "wx",
    });
    context.env.NIXCACHE_STATE = directory;
    record = {
      ...record,
      ...(await start(directory, port, "persist", context)),
    };
    writeFileSync(join(directory, "state.json"), JSON.stringify(record), {
      mode: 0o600,
    });
    context.env.NIX_CONFIG = `${context.env.NIX_CONFIG ?? ""}\nextra-substituters = ${record.url}\nextra-trusted-public-keys = ${publicKey}\nrequire-sigs = true`;
  } catch (error) {
    await stop(record, context.env);
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}
// Exchange the job's GitHub OIDC token for a short-lived Namespace token that
// may reveal only the signing key, in a keychain removed before returning.
async function signingKey(
  directory: string,
  context: Context,
): Promise<string | undefined> {
  const {
    ACTIONS_ID_TOKEN_REQUEST_URL: url,
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: bearer,
    GITHUB_REF: ref,
  } = context.env;
  // The trust relationship reveals the key to main jobs only.
  if (
    ref !== "refs/heads/main" ||
    url === undefined ||
    url === "" ||
    bearer === undefined ||
    bearer === ""
  )
    return undefined;
  const tenant = required(context.env, "NIX_CACHE_TENANT");
  const secret = required(context.env, "NIX_CACHE_SIGNING_SECRET");
  const request = new URL(url);
  request.searchParams.set("audience", "namespace-nix-signing");
  const response = await fetch(request, {
    headers: { Authorization: `bearer ${bearer}` },
    signal: context.signal,
  });
  if (!response.ok)
    throw new Error(`GitHub OIDC token request failed (${response.status})`);
  // GitHub's OIDC token endpoint documents this shape; the value is checked.
  const { value: jwt } = (await response.json()) as { value?: string };
  if (jwt === undefined || jwt === "")
    throw new Error("GitHub returned no OIDC token");
  const home = mkdtempSync(join(directory, "signer-"));
  try {
    const signer = {
      env: { ...context.env, XDG_CONFIG_HOME: home, TMPDIR: home },
      signal: context.signal,
    };
    await run(
      "nsc",
      [
        "auth",
        "exchange-oidc-token",
        "--keychain",
        "signer",
        "--tenant_id",
        tenant,
        "--token",
        jwt,
        "--duration",
        "15m",
      ],
      signer,
    );
    const envdef = join(home, "envdef");
    writeFileSync(envdef, `KEY=${secret}\n`, { mode: 0o600, flag: "wx" });
    const exported = (
      await run(
        "nsc",
        ["--keychain", "signer", "vault", "export", "--envdef", envdef],
        signer,
      )
    )
      .split("\n")
      .at(-1);
    if (
      exported === undefined ||
      exported === "" ||
      dirname(resolve(exported)) !== home
    )
      throw new Error("Unexpected Vault export path");
    const key = /^KEY=(.+)$/m.exec(readFileSync(exported, "utf8"))?.[1];
    if (key === undefined || key === "")
      throw new Error("Vault export has no signing key");
    return key.trim();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
async function ciFinish(context: Context): Promise<void> {
  const current = state(context.env);
  if (
    !current ||
    !(await owned(current.record, context.env)) ||
    !(await ready(current.record.url))
  )
    throw new Error("No managed Namespace cache is running");
  const privateKey = await signingKey(current.directory, context);
  if (privateKey === undefined) {
    // Only main jobs sign; branch and fork jobs only read.
    console.log(
      "Namespace Nix cache: not a main job with an OIDC token; not publishing.",
    );
    return;
  }
  if (
    (await run(
      "nix",
      ["key", "convert-secret-to-public"],
      context,
      `${privateKey}\n`,
    )) !== current.record.publicKey
  )
    throw new Error("Nix cache signing keys do not match");
  const paths = await run("nix", ["path-info", "--all"], context);
  if (!paths) return;
  const key = join(current.directory, "secret.key");
  let created = false;
  try {
    writeFileSync(key, `${privateKey}\n`, { mode: 0o600, flag: "wx" });
    created = true;
    const destination = new URL(current.record.url);
    destination.searchParams.set("secret-key", key);
    await run(
      "nix",
      ["copy", "--stdin", "--to", destination.href],
      context,
      `${paths}\n`,
    );
  } finally {
    if (created) rmSync(key, { force: true });
  }
}
async function ciCleanup(context: Context): Promise<void> {
  const current = state(context.env);
  if (!current) return;
  await stop(current.record, context.env);
  rmSync(current.directory, { recursive: true, force: true });
}

export async function namespaceCli(
  args: readonly string[],
  environment: Environment = process.env,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const [command, action, ...rest] = args;
  if (command !== "nixcache")
    throw new Error("Usage: factory-namespace nixcache proxy|publish|cleanup");
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      port: { type: "string", default: environment.NIX_CACHE_PORT ?? "18765" },
    },
  });
  if (positionals.length) throw new Error("Unexpected cache arguments");
  const port = Number(values.port);
  if (
    !/^[0-9]+$/.test(values.port) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  )
    throw new Error("Invalid loopback port");
  const context = { env: environment, signal };
  if (action === "cleanup") {
    await ciCleanup(context);
    return;
  }
  if (action === "proxy") await ciStart(port, context);
  else if (action === "publish") await ciFinish(context);
  else throw new Error("Expected proxy, publish or cleanup");
}

// The runner's own Namespace identity issues a short-lived Turbo token, so no
// standing TURBO_TOKEN exists. Tasks reach the cache only through a local
// proxy that holds the token and accepts only artifacts main's Sign job
// signed with the cache signing key. On main, Turbo's uploads stay in the
// unsigned directory for Sign; without the public key, Turbo stays local.
async function turboCache(
  context: Context,
): Promise<{ env: Environment; proxy?: TurboProxy }> {
  const publicKey = context.env.NIX_CACHE_PUBLIC_KEY?.trim() ?? "";
  if (publicKey === "") return { env: { TURBO_CACHE: "local:rw" } };
  // nsc's JSON output has these fields; the check below rejects missing ones.
  const setup = JSON.parse(
    await run(
      "nsc",
      [
        "cache",
        "turborepo",
        "setup",
        "--team",
        "main",
        "--token_duration",
        "2h",
        "-o",
        "json",
      ],
      context,
    ),
  ) as { api?: string; team?: string; token?: string };
  if (
    setup.api === undefined ||
    setup.api === "" ||
    setup.team === undefined ||
    setup.team === "" ||
    setup.token === undefined ||
    setup.token === ""
  )
    throw new Error("Namespace returned no Turbo cache token");
  if (context.env.GITHUB_ACTIONS === "true")
    console.log(`::add-mask::${setup.token}`);
  const unsigned = context.env.QUANTILE_CACHE_UNSIGNED_DIR ?? "";
  const proxy = await startTurboProxy({
    upstream: setup.api,
    token: setup.token,
    team: setup.team,
    publicKey,
    unsignedDir: unsigned === "" ? undefined : join(unsigned, "turbo"),
  });
  return {
    proxy,
    env: {
      TURBO_API: proxy.url,
      TURBO_TEAM: setup.team,
      TURBO_TOKEN: "local-proxy",
      // On main, a job reads only the remote cache, whose artifacts the proxy
      // verifies; the local cache on the shared volume is unverified.
      TURBO_CACHE: unsigned === "" ? "local:rw,remote:r" : "local:w,remote:rw",
    },
  };
}

// Write what this job built for main's Sign job, which signs and pushes it:
// unsigned NARs and narinfos of the unsigned paths registered here, which
// include files that evaluation adds to the store. Paths that cache.nixos.org
// or Cachix already serve are left out. nix copy to a file cache needs each
// reference to be there, so stub narinfos stand in for references built
// elsewhere until the copy finishes.
export async function collectNix(
  directory: string,
  since: number,
  context: Context,
): Promise<number> {
  // nix path-info --json-format 2 documents this shape.
  const { info } = JSON.parse(
    await run(
      "nix",
      ["path-info", "--all", "--json", "--json-format", "2"],
      context,
    ),
  ) as {
    info: Record<
      string,
      {
        narHash: string;
        narSize: number;
        references: string[];
        signatures?: string[];
        registrationTime?: number;
      } | null
    >;
  };
  const until = Math.floor(Date.now() / 1000);
  const registered = Object.entries(info)
    .filter(
      ([name, path]) =>
        path !== null &&
        !name.endsWith(".drv") &&
        (path.signatures ?? []).length === 0 &&
        (path.registrationTime ?? 0) >= since &&
        (path.registrationTime ?? 0) <= until,
    )
    .map(([name]) => name);
  const served = await published(
    registered.map((name) => name.slice(0, 32)),
    [
      "https://cache.nixos.org",
      `https://${required(context.env, "GITHUB_REPOSITORY_OWNER")}.cachix.org`,
    ],
  );
  const built = registered.filter((name) => !served.has(name.slice(0, 32)));
  if (built.length === 0) return 0;
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "nix-cache-info"), "StoreDir: /nix/store\n");
  const inside = new Set(built);
  const stubs = new Set<string>();
  for (const name of built)
    for (const reference of info[name]?.references ?? [])
      if (!inside.has(reference)) stubs.add(reference);
  const stubFiles = [...stubs].map((name) => {
    const path = info[name];
    if (!path) throw new Error(`Missing path info for ${name}`);
    const file = join(directory, `${name.slice(0, 32)}.narinfo`);
    writeFileSync(
      file,
      `StorePath: /nix/store/${name}\nURL: nar/stub\nCompression: none\nNarHash: ${path.narHash}\nNarSize: ${path.narSize}\nReferences: \n`,
    );
    return file;
  });
  try {
    await run(
      "nix",
      [
        "copy",
        "--no-recursive",
        "--stdin",
        "--to",
        `file://${directory}?compression=xz`,
      ],
      context,
      `${built.map((name) => `/nix/store/${name}`).join("\n")}\n`,
    );
  } finally {
    for (const file of stubFiles) rmSync(file, { force: true });
  }
  return built.length;
}

export async function withNixCache<T>(
  task: (environment: Environment) => Promise<T>,
  environment: Environment = process.env,
  signal?: AbortSignal,
): Promise<T> {
  const env = { ...environment };
  const unsigned = env.QUANTILE_CACHE_UNSIGNED_DIR ?? "";
  // Each job runs on a fresh VM, so collect what was registered since it
  // booted, including the dev shell. Paths on the shared volume were
  // registered by earlier jobs, possibly branch jobs, and are never collected.
  const since = Math.floor(Date.now() / 1000 - uptime());
  // Check and Test hold no OIDC token: on main they pack what they built
  // into one archive in Namespace's unsigned namespace and pass its SHA-256
  // to their Sign job, which checks it, then signs and pushes the contents.
  const collected = async (result: T): Promise<T> => {
    if (unsigned !== "") {
      const context = { env, signal };
      mkdirSync(unsigned, { recursive: true });
      const count = await collectNix(join(unsigned, "nix"), since, context);
      const archive = `${unsigned}.archive`;
      const sha256 = writeArchive(unsigned, archive);
      const path = archivePath(env);
      await run(
        "nsc",
        [
          "artifact",
          "upload",
          archive,
          path,
          "--namespace",
          "unsigned",
          "--expires_in",
          "24h",
        ],
        context,
      );
      appendFileSync(required(env, "GITHUB_OUTPUT"), `archive=${sha256}\n`);
      console.log(
        `Uploaded ${count} unsigned Nix paths for the Sign job to ${path} (sha256 ${sha256}).`,
      );
    }
    return result;
  };
  // Public repositories read Nix from Cachix, so their tasks only need the
  // Namespace Turbo cache. Private repositories also read the Namespace Nix
  // cache.
  if (env.NIX_CACHE_PROVIDER === "cachix") {
    const turbo = await turboCache({ env, signal });
    try {
      return await collected(
        await task({ ...childEnvironment(env), ...turbo.env }),
      );
    } finally {
      await turbo.proxy?.close();
    }
  }
  if (env.NIX_CACHE_PROVIDER !== "namespace")
    return task(childEnvironment(env));
  let turbo: TurboProxy | undefined;
  try {
    await namespaceCli(["nixcache", "proxy"], env, signal);
    const cache = await turboCache({ env, signal });
    turbo = cache.proxy;
    const result = await task({ ...childEnvironment(env), ...cache.env });
    // Only a job with an OIDC token publishes itself: Build, until it gets a
    // Sign job.
    if (unsigned === "")
      await namespaceCli(["nixcache", "publish"], env, signal);
    return await collected(result);
  } finally {
    await turbo?.close();
    await ciCleanup({ env });
  }
}

export async function main(): Promise<void> {
  const abort = new AbortController();
  const cancel = () => abort.abort();
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  try {
    const output = await namespaceCli(
      process.argv.slice(2),
      process.env,
      abort.signal,
    );
    const githubEnv = process.env.GITHUB_ENV ?? "";
    if (process.argv[3] === "proxy" && githubEnv !== "") {
      for (const name of ["NIXCACHE_STATE", "NIX_CONFIG"]) {
        const delimiter = `NIXCACHE_${randomBytes(16).toString("hex")}`;
        appendFileSync(
          githubEnv,
          `${name}<<${delimiter}\n${process.env[name]}\n${delimiter}\n`,
          { mode: 0o600 },
        );
      }
    }
    if (output !== undefined) process.stdout.write(output);
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "Namespace cache command failed",
    );
    process.exitCode = abort.signal.aborted ? 130 : 1;
  } finally {
    process.removeListener("SIGINT", cancel);
    process.removeListener("SIGTERM", cancel);
  }
}

if (
  process.argv[1] &&
  pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url
)
  await main();
