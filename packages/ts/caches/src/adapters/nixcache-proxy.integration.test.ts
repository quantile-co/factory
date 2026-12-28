import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { fakeNixcache } from "../test/fake-nixcache.ts";
import { startNixcache } from "./nixcache-proxy.ts";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "factory-nixcache-proxy-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

async function refused(url: string): Promise<void> {
  const probe = connect(Number(new URL(url).port), "127.0.0.1");
  try {
    await expect(
      once(probe, "connect", { signal: AbortSignal.timeout(2_000) }),
    ).rejects.toMatchObject({ code: "ECONNREFUSED" });
  } finally {
    probe.destroy();
  }
}

it("starts the proxy without the job's OIDC request, waits until it answers and stops it", async () => {
  const nixcache = fakeNixcache(root);
  const directory = join(root, "work");
  const proxy = await startNixcache({
    nixcache: nixcache.path,
    directory,
    environment: {
      ...process.env,
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: "github-request",
      ACTIONS_ID_TOKEN_REQUEST_URL: "http://127.0.0.1:9/token",
    },
  });
  expect((await fetch(`${proxy.url}/nix-cache-info`)).ok).toBe(true);
  // Without a volume, the proxy's cache is in the job's own directory.
  expect(nixcache.starts()).toEqual([
    `-foreground -listen 127.0.0.1:* -cache_dir ${directory}/nixcache -cache-upstream=persist`,
  ]);
  // Its diagnostics may name credentials, so only the job's user reads them.
  expect(readFileSync(join(directory, "nixcache.log"), "utf8")).toBe("");
  await proxy.stop();
  await refused(proxy.url);
  // Stopping twice is harmless.
  await proxy.stop();
}, 30_000);

it("keeps the proxy's cache on the volume when the job has one", async () => {
  const nixcache = fakeNixcache(root);
  const proxy = await startNixcache({
    nixcache: nixcache.path,
    directory: join(root, "work"),
    persisted: join(root, "volume"),
    environment: process.env,
  });
  await proxy.stop();
  expect(nixcache.starts()).toEqual([
    `-foreground -listen 127.0.0.1:* -cache_dir ${root}/volume/nixcache -cache-upstream=persist`,
  ]);
}, 30_000);

it("fails when the proxy exits before it answers, or the job is cancelled", async () => {
  const broken = join(root, "nixcache");
  writeFileSync(broken, "#!/bin/sh\nexit 3\n", { mode: 0o755 });
  const options = {
    nixcache: broken,
    directory: join(root, "work"),
    environment: process.env,
  };
  await expect(startNixcache(options)).rejects.toThrow("nixcache exited");
  await expect(
    startNixcache(
      { ...options, nixcache: join(root, "missing") },
      AbortSignal.abort(new Error("Job cancelled")),
    ),
  ).rejects.toThrow("Job cancelled");
}, 30_000);
