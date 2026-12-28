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
import { afterEach, beforeEach, expect, it } from "vitest";
import { serve, start } from "../services/serve.ts";
import type { NixcacheOptions } from "../types/proxy-options.ts";
import { AmpOrb } from "./amp-orb.ts";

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
  temporary = mkdtempSync(join(tmpdir(), "factory-nixcache-"));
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
  // The orb's tools are found on PATH, as in an orb.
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

it("restarts the orb service on every start and keeps one Nix config block", () => {
  const conf = join(options.configHome, "nix", "nix.conf");
  const orb = new AmpOrb(options, process.env);
  // An orb with no nix.conf yet gets one.
  start(orb, options, "exec run");
  expect(readFileSync(conf, "utf8")).toBe(
    "# >>> factory nixcache\nextra-substituters = http://127.0.0.1:18765\nextra-trusted-public-keys = fixture-cache:public\n# <<< factory nixcache\n",
  );
  writeFileSync(conf, `max-jobs = 4\n${readFileSync(conf, "utf8")}cores = 2\n`);
  start(orb, options, "exec run");
  expect(readFileSync(conf, "utf8")).toBe(
    "max-jobs = 4\ncores = 2\n# >>> factory nixcache\nextra-substituters = http://127.0.0.1:18765\nextra-trusted-public-keys = fixture-cache:public\n# <<< factory nixcache\n",
  );
  const restart = [
    "amp orb service start factory-nixcache --port 18765 --command exec run",
    "amp orb service restart factory-nixcache",
  ];
  expect(calls()).toEqual([...restart, ...restart]);
});

it("exchanges the orb identity for a read-only token, then serves the cache until the proxy exits", async () => {
  const keychain = join(options.configHome, "ns", "keychain");
  fake(
    "nsc",
    `
const dir = ${JSON.stringify(keychain)};
fs.mkdirSync(dir, { recursive: true });
if (process.argv[2] === "cache") {
  if (process.env.NSC_TOKEN_FILE !== dir + "/factory-nixcache.json") process.exit(9);
  process.stdout.write("TURBO_API=https://turbo.example\\nTURBO_TEAM=main\\nTURBO_TOKEN=nsct_fixture\\nTURBO_CACHE=local:rw,remote:r\\n");
} else {
  fs.writeFileSync(dir + "/factory-nixcache.json", JSON.stringify({ bearer_token: "exchanged" }));
}`,
  );
  fake(
    "nixcache",
    `fs.appendFileSync(${JSON.stringify(log)}, "token " + fs.readFileSync(process.env.NSC_TOKEN_FILE, "utf8") + "\\n"); process.exit(3);`,
  );
  // A crashed proxy ends the service with its status so the supervisor restarts it.
  expect(await serve(new AmpOrb(options, process.env))).toBe(3);
  expect(calls()).toEqual([
    "amp orb id-token --audience namespace-nixcache --subject-scope workspace --ttl-seconds 600",
    "nsc auth exchange-oidc-token --tenant_id tenant_fixture --token fixture-jwt --duration 24h --keychain factory-nixcache",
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

it("serves Nix and leaves Turbo's config alone when Namespace issues no Turbo token", async () => {
  fake("nsc", `if (process.argv[2] === "cache") process.exit(1);`);
  fake("nixcache", "process.exit(0);");
  const orb = new AmpOrb(options, process.env);
  expect(orb.configureTurbo("factory-nixcache")).toBe(false);
  expect(existsSync(join(options.configHome, "turborepo"))).toBe(false);
  expect(await orb.proxy("factory-nixcache", 60_000)).toBe(0);
});

it("stops the proxy at the end of its token's lifetime", async () => {
  fake("nixcache", "setTimeout(() => {}, 60_000);");
  expect(
    await new AmpOrb(options, process.env).proxy("factory-nixcache", 200),
  ).toBe(undefined);
});
