// In an Amp orb: the Namespace cache reader. `start` (re)starts it as an orb
// service and points Nix at it; `serve` is that service. The tenant's trust
// relationship grants only blob read and exists on nix-cache, so the proxy
// never publishes or falls back upstream.
import type { NixcacheOptions } from "../types/proxy-options.ts";
import type { Orb } from "./orb.ts";

/** The orb service's name, and the keychain its Namespace token is kept in. */
const service = "factory-nixcache";
const begin = "# >>> factory nixcache";
const end = "# <<< factory nixcache";
// nixcache reads its token once, and exchanged tokens last at most 24h, so
// restart it with a fresh token before then.
const lifetime = 23 * 60 * 60 * 1000;

/** `config`, a nix.conf, with exactly one block that points Nix at the reader. */
export function nixConfig(config: string, options: NixcacheOptions): string {
  const kept: string[] = [];
  let inside = false;
  for (const line of config === "" ? [] : config.split("\n")) {
    if (line === begin) inside = true;
    else if (line === end) inside = false;
    else if (!inside) kept.push(line);
  }
  if (kept.at(-1) === "") kept.pop();
  return [
    ...kept,
    begin,
    `extra-substituters = http://127.0.0.1:${options.port}`,
    `extra-trusted-public-keys = ${options.publicKey}`,
    end,
    "",
  ].join("\n");
}

/**
 * Start the reader's orb service, which runs `command`, and give Nix one
 * config block for it. Restarts on every call to replace a token that
 * expired while the orb was paused; start alone keeps a running service.
 */
export function start(
  orb: Orb,
  options: NixcacheOptions,
  command: string,
): void {
  orb.restartService(service, options.port, command);
  orb.writeNixConfig(nixConfig(orb.readNixConfig(), options));
}

/**
 * The orb service: exchange the orb's workload identity for a read-only
 * Namespace token, refresh Turbo's cache token, and serve the Nix cache until
 * the token nears its end. Resolves with the exit status the service
 * supervisor sees, so a crashed proxy restarts.
 */
export async function serve(orb: Orb): Promise<number> {
  for (;;) {
    try {
      orb.login(service);
    } catch {
      orb.warn("Namespace Nix cache: token exchange failed; retrying in 60s.");
      await orb.wait(60_000);
      return 1;
    }
    // The same identity may read the Namespace Turbo cache.
    if (!orb.configureTurbo(service))
      orb.warn("Namespace Turbo cache: token setup failed; Turbo stays local.");
    const status = await orb.proxy(service, lifetime);
    if (status !== undefined) return status;
  }
}
