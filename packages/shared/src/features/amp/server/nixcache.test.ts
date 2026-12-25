import {
  appendFileSync,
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
import { afterEach, beforeEach, expect, it } from "vitest";
import type { NixcacheOptions } from "../types.ts";
import { readNixcacheConfig, runNixcache, startNixcache } from "./nixcache.ts";

let temporary: string;
let log: string;
let options: NixcacheOptions;
const path = process.env.PATH;

// Each fake tool records its name and arguments, then runs code.
function fake(name: string, code = ""): void {
  const file = join(temporary, "bin", name);
  writeFileSync(
    file,
    `#!${process.execPath}
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(log)}, ${JSON.stringify(name)} + " " + process.argv.slice(2).join(" ") + "\\n");
${code}`,
  );
  chmodSync(file, 0o755);
}

function calls(): string[] {
  return existsSync(log) ? readFileSync(log, "utf8").trimEnd().split("\n") : [];
}

beforeEach(() => {
  temporary = mkdtempSync(join(tmpdir(), "factory-amp-nixcache-"));
  mkdirSync(join(temporary, "bin"));
  log = join(temporary, "calls");
  options = {
    tenant: "tenant_fixture",
    publicKey: "fixture-cache:public",
    port: 18765,
    audience: "namespace-nixcache",
    configHome: join(temporary, "config"),
    cacheHome: join(temporary, "cache"),
  };
  process.env.PATH = `${join(temporary, "bin")}:${path}`;
  fake(
    "amp",
    `if (process.argv[3] === "id-token") process.stdout.write("fixture-jwt");`,
  );
});

afterEach(() => {
  process.env.PATH = path;
  rmSync(temporary, { recursive: true, force: true });
});

it("does nothing without a tenant or the cache's public key", async () => {
  for (const disabled of [{ tenant: "" }, { publicKey: "" }]) {
    startNixcache({ ...options, ...disabled }, "exec run");
    expect(await runNixcache({ ...options, ...disabled })).toBe(0);
  }
  expect(calls()).toEqual([]);
  expect(existsSync(options.configHome)).toBe(false);
});

it("restarts the orb service on every start and keeps one Nix config block", () => {
  const conf = join(options.configHome, "nix", "nix.conf");
  mkdirSync(join(options.configHome, "nix"), { recursive: true });
  writeFileSync(conf, "max-jobs = 4\n");
  startNixcache(options, "exec run");
  appendFileSync(conf, "cores = 2\n");
  startNixcache(options, "exec run");
  expect(readFileSync(conf, "utf8")).toBe(
    "max-jobs = 4\ncores = 2\n# >>> factory nixcache\nextra-substituters = http://127.0.0.1:18765\nextra-trusted-public-keys = fixture-cache:public\n# <<< factory nixcache\n",
  );
  const start = [
    "amp orb service start factory-amp-nixcache --port 18765 --command exec run",
    "amp orb service restart factory-amp-nixcache",
  ];
  expect(calls()).toEqual([...start, ...start]);
});

it("exchanges the orb identity for a read-only token, then serves the cache until the proxy exits", async () => {
  const keychain = join(options.configHome, "ns", "keychain");
  fake(
    "nsc",
    `
const dir = ${JSON.stringify(keychain)};
fs.mkdirSync(dir, { recursive: true });
if (process.argv[2] === "cache") {
  if (process.env.NSC_TOKEN_FILE !== dir + "/factory-amp-nixcache.json") process.exit(9);
  process.stdout.write("TURBO_API=https://turbo.example\\nTURBO_TEAM=main\\nTURBO_TOKEN=nsct_fixture\\nTURBO_CACHE=local:rw,remote:r\\n");
} else {
  fs.writeFileSync(dir + "/factory-amp-nixcache.json", JSON.stringify({ bearer_token: "exchanged" }));
}`,
  );
  fake(
    "nixcache",
    `fs.appendFileSync(${JSON.stringify(log)}, "token " + fs.readFileSync(process.env.NSC_TOKEN_FILE, "utf8") + "\\n"); process.exit(3);`,
  );
  // A crashed proxy ends the service with its status so the supervisor restarts it.
  expect(await runNixcache(options)).toBe(3);
  expect(calls()).toEqual([
    "amp orb id-token --audience namespace-nixcache --subject-scope workspace --ttl-seconds 600",
    "nsc auth exchange-oidc-token --tenant_id tenant_fixture --token fixture-jwt --duration 24h --keychain factory-amp-nixcache",
    // The exchanged identity, not a stored token, issues a read-only Turbo token.
    "nsc cache turborepo setup --team main --read-only --token_duration 23h",
    `nixcache -foreground -listen 127.0.0.1:18765 -cache_dir ${options.cacheHome}/nixcache/orb -cache-upstream=off`,
    'token {"bearer_token":"exchanged"}',
  ]);
  expect(
    JSON.parse(
      readFileSync(
        join(options.configHome, "turborepo", "config.json"),
        "utf8",
      ),
    ),
  ).toEqual({
    apiUrl: "https://turbo.example",
    teamSlug: "main",
    token: "nsct_fixture",
  });
});

it("reads the config Nix wrote and rejects one missing a field", () => {
  const config = join(temporary, "config.json");
  const { configHome, cacheHome, ...written } = options;
  writeFileSync(config, JSON.stringify(written));
  expect(readNixcacheConfig(config, { configHome, cacheHome })).toEqual(
    options,
  );
  writeFileSync(config, JSON.stringify({ ...written, port: "18765" }));
  expect(() => readNixcacheConfig(config, { configHome, cacheHome })).toThrow(
    "needs a tenant, publicKey, port and audience",
  );
});
