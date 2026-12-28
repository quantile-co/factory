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
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { nixcacheCommand } from "./nixcache-command.ts";

let temporary: string;
let log: string;
let config: string;

function calls(): string[] {
  return existsSync(log) ? readFileSync(log, "utf8").trimEnd().split("\n") : [];
}

async function factory(...args: string[]): Promise<void> {
  await nixcacheCommand.parseAsync(args, { from: "user" });
}

beforeEach(() => {
  temporary = mkdtempSync(join(tmpdir(), "factory-nixcache-command-"));
  mkdirSync(join(temporary, "bin"));
  log = join(temporary, "calls");
  config = join(temporary, "nixcache.json");
  writeFileSync(
    config,
    JSON.stringify({
      tenant: "tenant_fixture",
      publicKey: "fixture-cache:public",
      port: 18765,
      audience: "namespace-nixcache",
    }),
  );
  // A fake `amp` records what the command asks the orb to do.
  const amp = join(temporary, "bin", "amp");
  writeFileSync(
    amp,
    `#!${process.execPath}
require("node:fs").appendFileSync(${JSON.stringify(log)}, "amp " + process.argv.slice(2).join(" ") + "\\n");`,
  );
  chmodSync(amp, 0o755);
  vi.stubEnv("PATH", `${join(temporary, "bin")}:${process.env.PATH}`);
  vi.stubEnv("XDG_CONFIG_HOME", join(temporary, "config"));
  vi.stubEnv("XDG_CACHE_HOME", join(temporary, "cache"));
  vi.stubEnv("AMP_ORB", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(temporary, { recursive: true, force: true });
});

it("does nothing outside an Amp orb, even without a readable config", async () => {
  await factory("start", "--config", join(temporary, "missing.json"));
  expect(calls()).toEqual([]);
  expect(existsSync(join(temporary, "config"))).toBe(false);
});

it("starts the orb service with a command that runs this same command", async () => {
  vi.stubEnv("AMP_ORB", "1");
  await factory("start", "--config", config);
  const [started, restarted] = calls();
  expect(started).toMatch(
    /^amp orb service start factory-nixcache --port 18765 --command exec '.+' 'nixcache' 'run' '--config' '.+nixcache\.json'$/u,
  );
  expect(restarted).toBe("amp orb service restart factory-nixcache");
  // Nix reads the reader's loopback address from the user's nix.conf.
  expect(
    readFileSync(join(temporary, "config", "nix", "nix.conf"), "utf8"),
  ).toContain("extra-substituters = http://127.0.0.1:18765\n");
});

it("names the config file an orb cannot read", async () => {
  vi.stubEnv("AMP_ORB", "1");
  const missing = join(temporary, "missing.json");
  await expect(factory("start", "--config", missing)).rejects.toThrow(
    `Cannot read the Namespace cache reader config ${missing}`,
  );
});

it("accepts only start and run", async () => {
  nixcacheCommand.exitOverride().configureOutput({ writeErr: () => {} });
  await expect(factory("stop", "--config", config)).rejects.toThrow(
    "expected start or run",
  );
});
