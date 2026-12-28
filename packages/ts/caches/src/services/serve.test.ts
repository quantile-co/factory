import { expect, it } from "vitest";
import { FakeOrb } from "../adapters/fakes/fake-orb.ts";
import type { NixcacheOptions } from "../types/proxy-options.ts";
import { nixConfig, serve, start } from "./serve.ts";

const options: NixcacheOptions = {
  tenant: "tenant_fixture",
  publicKey: "fixture-cache:public",
  port: 18765,
  audience: "namespace-nixcache",
  configHome: "/home/user/.config",
  cacheHome: "/home/user/.cache",
};
const block =
  "# >>> factory nixcache\nextra-substituters = http://127.0.0.1:18765\nextra-trusted-public-keys = fixture-cache:public\n# <<< factory nixcache\n";

it("keeps the user's Nix settings and exactly one block for the reader", () => {
  expect(nixConfig("", options)).toBe(block);
  const once = nixConfig("max-jobs = 4\n", options);
  expect(once).toBe(`max-jobs = 4\n${block}`);
  // A setting added after the block, then a reader on another port.
  expect(nixConfig(`${once}cores = 2\n`, { ...options, port: 18766 })).toBe(
    `max-jobs = 4\ncores = 2\n${block.replace("18765", "18766")}`,
  );
});

it("restarts the orb service on every start and points Nix at it", () => {
  const orb = new FakeOrb({ nixConfig: "max-jobs = 4\n" });
  start(orb, options, "exec factory nixcache run");
  start(orb, options, "exec factory nixcache run");
  expect(orb.calls).toEqual([
    "restart factory-nixcache on 18765: exec factory nixcache run",
    "restart factory-nixcache on 18765: exec factory nixcache run",
  ]);
  expect(orb.nixConfig).toBe(`max-jobs = 4\n${block}`);
});

it("exchanges the orb identity, refreshes Turbo's token and serves until the proxy exits", async () => {
  const orb = new FakeOrb({ statuses: [3] });
  // A crashed proxy ends the service with its status so the supervisor restarts it.
  expect(await serve(orb)).toBe(3);
  expect(orb.calls).toEqual([
    "login factory-nixcache",
    "turbo factory-nixcache",
    "proxy factory-nixcache for 23h",
  ]);
  expect(orb.warnings).toEqual([]);
});

it("logs in again when the proxy reaches the end of its token's lifetime", async () => {
  const orb = new FakeOrb({ statuses: [undefined, 0] });
  expect(await serve(orb)).toBe(0);
  expect(orb.calls).toEqual([
    "login factory-nixcache",
    "turbo factory-nixcache",
    "proxy factory-nixcache for 23h",
    "login factory-nixcache",
    "turbo factory-nixcache",
    "proxy factory-nixcache for 23h",
  ]);
});

it("waits a minute and fails when the token exchange is refused", async () => {
  const orb = new FakeOrb({ refuseLogin: true });
  expect(await serve(orb)).toBe(1);
  expect(orb.calls).toEqual(["login factory-nixcache", "wait 60000"]);
  expect(orb.warnings).toEqual([
    "Namespace Nix cache: token exchange failed; retrying in 60s.",
  ]);
});

it("still serves Nix when Namespace issues no Turbo token", async () => {
  const orb = new FakeOrb({ turbo: false });
  expect(await serve(orb)).toBe(0);
  expect(orb.calls.at(-1)).toBe("proxy factory-nixcache for 23h");
  expect(orb.warnings).toEqual([
    "Namespace Turbo cache: token setup failed; Turbo stays local.",
  ]);
});
