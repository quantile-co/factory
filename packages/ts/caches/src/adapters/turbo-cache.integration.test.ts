import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { FakeTurboRemote } from "./fakes/fake-turbo-remote.ts";
import { checkTurbo, TurboCache, turboReport } from "./turbo-cache.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    execFileSync("chmod", ["-R", "u+w", root]);
    rmSync(root, { recursive: true });
  }
});
function temporary(): string {
  const root = mkdtempSync(join(tmpdir(), "factory-caches-"));
  roots.push(root);
  return root;
}
function sha(algorithm: string, data: string | Buffer): string {
  return createHash(algorithm).update(data).digest("hex");
}

it("keeps only listed Turbo bodies and rewrites their metadata", () => {
  const root = temporary();
  const cache = join(root, "cache");
  const runs = join(root, "runs");
  mkdirSync(cache);
  mkdirSync(runs);
  const kept = "a".repeat(16);
  const stale = "b".repeat(16);
  const unlisted = "c".repeat(16);
  for (const hash of [kept, stale, unlisted]) {
    writeFileSync(join(cache, `${hash}.tar.zst`), `body ${hash}`);
    writeFileSync(join(cache, `${hash}-meta.json`), "planted");
  }
  writeFileSync(
    join(runs, "run.json"),
    JSON.stringify({
      tasks: [{ hash: kept }, { hash: stale }, { hash: "d".repeat(16) }],
    }),
  );
  const listed = turboReport(cache, runs);
  expect(listed).toEqual({
    [kept]: sha("sha256", `body ${kept}`),
    [stale]: sha("sha256", `body ${stale}`),
  });
  writeFileSync(join(cache, `${stale}.tar.zst`), "replaced by a branch");
  expect(checkTurbo(cache, listed)).toEqual({ kept: 1, deleted: 2 });
  expect(readdirSync(cache).sort()).toEqual([
    `${kept}-meta.json`,
    `${kept}.tar.zst`,
  ]);
  expect(
    JSON.parse(readFileSync(join(cache, `${kept}-meta.json`), "utf8")),
  ).toEqual({
    hash: kept,
    duration: 0,
  });
});

it("trusts the Turbo entries of every workflow's section and stays local without a public key", async () => {
  const root = temporary();
  const cache = join(root, "cache");
  const runs = join(root, "runs");
  mkdirSync(cache);
  mkdirSync(runs);
  const check = "a".repeat(16);
  const test = "b".repeat(16);
  const unlisted = "c".repeat(16);
  for (const hash of [check, test, unlisted])
    writeFileSync(join(cache, `${hash}.tar.zst`), `body ${hash}`);
  writeFileSync(
    join(runs, "run.json"),
    JSON.stringify({ tasks: [{ hash: check }] }),
  );
  const remote = new FakeTurboRemote();
  const turbo = new TurboCache({
    cache,
    runs,
    remote,
    publicKey: "",
    unsigned: "",
    mask: () => undefined,
  });
  expect(await turbo.report()).toEqual({
    report: { turbo: { [check]: sha("sha256", `body ${check}`) } },
    message: "1 Turbo entries",
  });
  expect(
    turbo.verify({
      pnpm: {},
      sections: {
        check: { turbo: { [check]: sha("sha256", `body ${check}`) } },
        test: { turbo: { [test]: sha("sha256", `body ${test}`) } },
      },
    }),
  ).toBe("Turbo: kept 2 entries, deleted 1.");
  expect(turbo.verify(undefined)).toBe("Turbo: kept 0 entries, deleted 2.");
  // No public key, so nothing from the remote cache could be verified.
  const [hook] = turbo.hooks();
  expect(await hook?.setup({})).toEqual({ env: { TURBO_CACHE: "local:rw" } });
  expect(remote.durations).toEqual([]);
});
