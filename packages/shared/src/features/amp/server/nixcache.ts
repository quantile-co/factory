// The Amp orb Namespace cache reader. `startNixcache` (re)starts it as an orb
// service and points Nix at it; `runNixcache` is that service. The tenant's
// trust relationship grants only blob read and exists on nix-cache, so the
// proxy never publishes or falls back upstream.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { NixcacheOptions } from "../types.ts";

const service = "factory-amp-nixcache";
const begin = "# >>> factory nixcache";
const end = "# <<< factory nixcache";
// nixcache reads its token once, and exchanged tokens last at most 24h, so
// restart it with a fresh token before then.
const lifetime = 23 * 60 * 60 * 1000;

/** The reader's config Nix wrote at path, merged with the user's directories. */
export function readNixcacheConfig(
  path: string,
  directories: Pick<NixcacheOptions, "configHome" | "cacheHome">,
): NixcacheOptions {
  let config: unknown;
  try {
    config = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(
      `Cannot read the Namespace cache reader config ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (
    typeof config !== "object" ||
    config === null ||
    !("tenant" in config) ||
    typeof config.tenant !== "string" ||
    !("publicKey" in config) ||
    typeof config.publicKey !== "string" ||
    !("port" in config) ||
    typeof config.port !== "number" ||
    !("audience" in config) ||
    typeof config.audience !== "string"
  )
    throw new Error(
      `${path} needs a tenant, publicKey, port and audience for the Namespace cache reader`,
    );
  const { tenant, publicKey, port, audience } = config;
  return { tenant, publicKey, port, audience, ...directories };
}

function enabled(options: NixcacheOptions): boolean {
  // Without the signing key Nix rejects every cached path.
  return options.tenant !== "" && options.publicKey !== "";
}

/** The nsc token file the exchanged identity writes and its readers use. */
function tokenFile(options: NixcacheOptions): string {
  return join(options.configHome, "ns", "keychain", `${service}.json`);
}

/**
 * Start the reader's orb service, which runs `command`, and give Nix one
 * config block for it. Restarts on every call to replace a token that
 * expired while the orb was paused; start alone keeps a running service.
 */
export function startNixcache(options: NixcacheOptions, command: string): void {
  if (!enabled(options)) return;
  process.umask(0o077);
  const port = String(options.port);
  execFileSync(
    "amp",
    ["orb", "service", "start", service, "--port", port, "--command", command],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  execFileSync("amp", ["orb", "service", "restart", service], {
    stdio: ["ignore", "ignore", "inherit"],
  });
  const directory = join(options.configHome, "nix");
  const conf = join(directory, "nix.conf");
  mkdirSync(directory, { recursive: true });
  const kept: string[] = [];
  let inside = false;
  for (const line of existsSync(conf)
    ? readFileSync(conf, "utf8").split("\n")
    : []) {
    if (line === begin) inside = true;
    else if (line === end) inside = false;
    else if (!inside) kept.push(line);
  }
  if (kept.at(-1) === "") kept.pop();
  writeFileSync(
    conf,
    [
      ...kept,
      begin,
      `extra-substituters = http://127.0.0.1:${port}`,
      `extra-trusted-public-keys = ${options.publicKey}`,
      end,
      "",
    ].join("\n"),
  );
}

// The same identity may read the Namespace Turbo cache. Turbo reads the cache
// URL, team and token from its global config, so every shell sees the
// refreshed token, and turbo.json names no cache, so Vercel builds use
// Vercel's. The turbo module requests remote reads.
function configureTurbo(options: NixcacheOptions): void {
  let output: string;
  try {
    output = execFileSync(
      "nsc",
      [
        "cache",
        "turborepo",
        "setup",
        "--team",
        "main",
        "--read-only",
        "--token_duration",
        "23h",
      ],
      {
        encoding: "utf8",
        env: { ...process.env, NSC_TOKEN_FILE: tokenFile(options) },
        stdio: ["ignore", "pipe", "inherit"],
      },
    );
  } catch {
    output = "";
  }
  const value = (name: string) =>
    output.match(new RegExp(`^${name}=(.+)$`, "m"))?.[1];
  const [apiUrl, teamSlug, token] = [
    value("TURBO_API"),
    value("TURBO_TEAM"),
    value("TURBO_TOKEN"),
  ];
  if (apiUrl === undefined || teamSlug === undefined || token === undefined) {
    console.error(
      "Namespace Turbo cache: token setup failed; Turbo stays local.",
    );
    return;
  }
  const directory = join(options.configHome, "turborepo");
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, "config.json"),
    `${JSON.stringify({ apiUrl, teamSlug, token })}\n`,
  );
}

/**
 * The orb service: exchange the orb's workload identity for a read-only
 * Namespace token, refresh Turbo's cache token, and serve the Nix cache until
 * the token nears its end. Resolves with the exit status the service
 * supervisor sees, so a crashed proxy restarts.
 */
export async function runNixcache(options: NixcacheOptions): Promise<number> {
  if (!enabled(options)) return 0;
  process.umask(0o077);
  for (;;) {
    try {
      const jwt = execFileSync(
        "amp",
        [
          "orb",
          "id-token",
          "--audience",
          options.audience,
          "--subject-scope",
          "workspace",
          "--ttl-seconds",
          "600",
        ],
        { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
      );
      execFileSync(
        "nsc",
        [
          "auth",
          "exchange-oidc-token",
          "--tenant_id",
          options.tenant,
          "--token",
          jwt,
          "--duration",
          "24h",
          "--keychain",
          service,
        ],
        { stdio: ["ignore", "ignore", "inherit"] },
      );
    } catch {
      console.error(
        "Namespace Nix cache: token exchange failed; retrying in 60s.",
      );
      await new Promise((done) => setTimeout(done, 60_000));
      return 1;
    }
    configureTurbo(options);
    const proxy = spawn(
      "nixcache",
      [
        "-foreground",
        "-listen",
        `127.0.0.1:${options.port}`,
        "-cache_dir",
        join(options.cacheHome, "nixcache", "orb"),
        "-cache-upstream=off",
      ],
      {
        env: { ...process.env, NSC_TOKEN_FILE: tokenFile(options) },
        stdio: "inherit",
      },
    );
    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      proxy.kill("SIGTERM");
    }, lifetime);
    const status = await new Promise<number>((done) => {
      proxy.on("error", () => done(127));
      proxy.on("exit", (code) => done(code ?? 1));
    });
    clearTimeout(timer);
    if (!expired) return status;
  }
}
