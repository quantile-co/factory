import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { parseNarinfo } from "../types/narinfo.ts";
import { fakeNixcache } from "./fakes/fake-nixcache.ts";
import { FakeSigner } from "./fakes/fake-signer.ts";
import { NamespaceBinaryCache } from "./namespace-binary-cache.ts";

const name = `${"a".repeat(32)}-library`;
const text = `StorePath: /nix/store/${name}\nURL: nar/library.nar\nNarHash: sha256:abc\nNarSize: 9\nReferences: ${name}\n`;
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "factory-namespace-binary-cache-"));
  mkdirSync(join(root, "unsigned", "nar"), { recursive: true });
  writeFileSync(join(root, "unsigned", "nar", "library.nar"), "nar bytes");
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

it("pushes each NAR, then its narinfo with the cache key's signature, and stops its proxy", async () => {
  const nixcache = fakeNixcache(root);
  const cache = new NamespaceBinaryCache({
    nixcache: nixcache.path,
    directory: join(root, "nixcache-push"),
    environment: process.env,
  });
  expect(cache.signs).toBe(true);
  await cache.push(
    join(root, "unsigned"),
    [parseNarinfo(`${"a".repeat(32)}.narinfo`, text)],
    new FakeSigner("main-1"),
  );
  expect(nixcache.uploads()).toEqual([
    {
      path: "/nar/library.nar",
      type: "application/x-nix-nar",
      body: "nar bytes",
    },
    {
      path: `/${"a".repeat(32)}.narinfo`,
      type: "text/x-nix-narinfo",
      // The signature covers Nix's fingerprint of the path.
      body: `${text}Sig: main-1:1;/nix/store/${name};sha256:abc;9;/nix/store/${name}\n`,
    },
  ]);
  expect(nixcache.starts()).toHaveLength(1);
}, 30_000);

it("pushes nothing without the cache signing key", async () => {
  const nixcache = fakeNixcache(root);
  const cache = new NamespaceBinaryCache({
    nixcache: nixcache.path,
    directory: join(root, "nixcache-push"),
    environment: process.env,
  });
  await expect(
    cache.push(join(root, "unsigned"), [
      parseNarinfo(`${"a".repeat(32)}.narinfo`, text),
    ]),
  ).rejects.toThrow("The Namespace Nix cache needs signed narinfos");
  expect(nixcache.starts()).toEqual([]);
});
