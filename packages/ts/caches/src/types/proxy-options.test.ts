import { expect, it } from "vitest";
import { parseNixcacheOptions } from "./proxy-options.ts";

const directories = { configHome: "/home/config", cacheHome: "/home/cache" };
const written = {
  tenant: "tenant_fixture",
  publicKey: "fixture-cache:public",
  port: 18765,
  audience: "namespace-nixcache",
};

it("reads the config Nix wrote and adds the user's directories", () => {
  expect(
    parseNixcacheOptions(JSON.stringify(written), "config.json", directories),
  ).toEqual({ ...written, ...directories });
});

it("rejects a config with a missing or mistyped field", () => {
  for (const wrong of [{ port: "18765" }, { publicKey: "" }, { tenant: 1 }])
    expect(() =>
      parseNixcacheOptions(
        JSON.stringify({ ...written, ...wrong }),
        "config.json",
        directories,
      ),
    ).toThrow("config.json needs a tenant, publicKey, port and audience");
});
