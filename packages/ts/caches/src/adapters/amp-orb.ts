// The Amp orb, for the Namespace cache reader: `amp orb` supervises the
// service and issues the orb's workload identity, nsc exchanges it for a
// read-only Namespace token, and nixcache serves the cache with it.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Orb } from "../services/orb.ts";
import type { NixcacheOptions } from "../types/proxy-options.ts";
import { runNixcache } from "./nixcache-proxy.ts";

export class AmpOrb implements Orb {
  readonly #options: NixcacheOptions;
  readonly #environment: Readonly<NodeJS.ProcessEnv>;

  /** `environment` is what the orb's tools start from. */
  constructor(
    options: NixcacheOptions,
    environment: Readonly<NodeJS.ProcessEnv>,
  ) {
    this.#options = options;
    this.#environment = environment;
    // The token file and the configs hold credentials.
    process.umask(0o077);
  }

  restartService(name: string, port: number, command: string): void {
    execFileSync(
      "amp",
      [
        "orb",
        "service",
        "start",
        name,
        "--port",
        String(port),
        "--command",
        command,
      ],
      { stdio: ["ignore", "ignore", "inherit"] },
    );
    execFileSync("amp", ["orb", "service", "restart", name], {
      stdio: ["ignore", "ignore", "inherit"],
    });
  }

  readNixConfig(): string {
    try {
      return readFileSync(this.#nixConfig(), "utf8");
    } catch {
      return "";
    }
  }

  writeNixConfig(text: string): void {
    mkdirSync(join(this.#options.configHome, "nix"), { recursive: true });
    writeFileSync(this.#nixConfig(), text);
  }

  login(keychain: string): void {
    const jwt = execFileSync(
      "amp",
      [
        "orb",
        "id-token",
        "--audience",
        this.#options.audience,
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
        this.#options.tenant,
        "--token",
        jwt,
        "--duration",
        "24h",
        "--keychain",
        keychain,
      ],
      { stdio: ["ignore", "ignore", "inherit"] },
    );
  }

  // Turbo reads the cache URL, team and token from its global config, so
  // every shell sees the refreshed token, and turbo.json names no cache, so
  // Vercel builds use Vercel's. The turbo module requests remote reads.
  configureTurbo(keychain: string): boolean {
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
          env: this.#withToken(keychain),
          stdio: ["ignore", "pipe", "inherit"],
        },
      );
    } catch {
      output = "";
    }
    const value = (name: string): string | undefined =>
      new RegExp(`^${name}=(.+)$`, "m").exec(output)?.[1];
    const [apiUrl, teamSlug, token] = [
      value("TURBO_API"),
      value("TURBO_TEAM"),
      value("TURBO_TOKEN"),
    ];
    if (apiUrl === undefined || teamSlug === undefined || token === undefined)
      return false;
    const directory = join(this.#options.configHome, "turborepo");
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, "config.json"),
      `${JSON.stringify({ apiUrl, teamSlug, token })}\n`,
    );
    return true;
  }

  async proxy(keychain: string, lifetime: number): Promise<number | undefined> {
    return runNixcache({
      port: this.#options.port,
      cacheDirectory: join(this.#options.cacheHome, "nixcache", "orb"),
      environment: this.#withToken(keychain),
      lifetime,
    });
  }

  async wait(milliseconds: number): Promise<void> {
    await delay(milliseconds);
  }

  warn(message: string): void {
    console.error(message);
  }

  #nixConfig(): string {
    return join(this.#options.configHome, "nix", "nix.conf");
  }

  /** The environment with the nsc token file the exchanged identity wrote. */
  #withToken(keychain: string): NodeJS.ProcessEnv {
    return {
      ...this.#environment,
      NSC_TOKEN_FILE: join(
        this.#options.configHome,
        "ns",
        "keychain",
        `${keychain}.json`,
      ),
    };
  }
}
