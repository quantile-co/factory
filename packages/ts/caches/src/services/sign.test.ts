import { FakeRunner } from "@quantile-co/factory-runner/adapters/fakes/fake-runner.ts";
import { expect, it } from "vitest";
import { FakeBinaryCache } from "../adapters/fakes/fake-binary-cache.ts";
import { FakeSigner } from "../adapters/fakes/fake-signer.ts";
import { FakeTurboRemote } from "../adapters/fakes/fake-turbo-remote.ts";
import { FakeVolume } from "../adapters/fakes/fake-volume.ts";
import type { Manifest, Report } from "../types/manifest.ts";
import { type SignDeps, sign, updateManifest } from "./sign.ts";
import { verifyManifest } from "./verify.ts";

const repository = "quantile-co/factory";
const main = new FakeSigner("main-1");
const library = `${"a".repeat(32)}-library`;
const program = `${"b".repeat(32)}-program`;
const task = "c".repeat(16);

function narinfo(name: string, ...needs: string[]): Record<string, string> {
  return {
    [`/unsigned/nix/${name.slice(0, 32)}.narinfo`]: `StorePath: /nix/store/${name}\nURL: nar/${name}.nar.xz\nNarHash: sha256:${name[0]}\nNarSize: 96\nReferences: ${needs.join(" ")}\n`,
  };
}
const report = (pnpm = {}, turbo = {}): Report => ({ pnpm, turbo });

interface Fixture {
  readonly deps: SignDeps;
  readonly runner: FakeRunner;
  readonly binaryCache: FakeBinaryCache;
  readonly turboRemote: FakeTurboRemote;
  readonly log: string[];
  /** Each manifest Sign wrote. */
  readonly written: string[];
}

function fixture(
  files: Readonly<Record<string, string>>,
  overrides: Partial<SignDeps> = {},
): Fixture {
  const runner = new FakeRunner({ secrets: { "signing-key": "main-1" } });
  const binaryCache = new FakeBinaryCache();
  const turboRemote = new FakeTurboRemote(1);
  const log: string[] = [];
  const written: string[] = [];
  return {
    runner,
    binaryCache,
    turboRemote,
    log,
    written,
    deps: {
      runner,
      volume: new FakeVolume(files),
      binaryCache,
      published: async () => new Set(),
      turboRemote,
      publicKey: "main-1:public",
      signingVaultObject: "signing-key",
      signer: (secret) => new FakeSigner(secret),
      readManifest: () => undefined,
      writeManifest: (text) => written.push(text),
      destination: "the Namespace Nix cache",
      log: (message) => log.push(message),
      ...overrides,
    },
  };
}

it("replaces pnpm and only the reporting workflow's section", () => {
  const first = verifyManifest(
    main,
    updateManifest(
      main,
      undefined,
      repository,
      "check",
      report(
        { "sha512-AA==\told@1.0.0": "1".repeat(64) },
        { [task]: "2".repeat(64) },
      ),
    ),
    repository,
  );
  const second = verifyManifest(
    main,
    updateManifest(
      main,
      first,
      repository,
      "test",
      report(
        { "sha512-BB==\tnew@1.0.0": "3".repeat(64) },
        { ["4".repeat(16)]: "5".repeat(64) },
      ),
    ),
    repository,
  );
  expect(second).toEqual({
    pnpm: { "sha512-BB==\tnew@1.0.0": "3".repeat(64) },
    sections: {
      check: { turbo: { [task]: "2".repeat(64) } },
      test: { turbo: { ["4".repeat(16)]: "5".repeat(64) } },
    },
  });
});

it("signs and pushes what main's job left, then signs its report into the manifest", async () => {
  const f = fixture({
    // The program refers to the library, so the library goes first.
    ...narinfo(program, library),
    ...narinfo(library),
    "/unsigned/nix/nar/library.nar.xz": "nar",
    [`/unsigned/turbo/${task}`]: "artifact",
    "/unsigned/report.json": JSON.stringify(
      report(
        { "sha512-AA==\ta@1.0.0": "1".repeat(64) },
        { [task]: "2".repeat(64) },
      ),
    ),
  });
  await sign(f.deps, "/unsigned");
  expect(f.runner.logins).toEqual(["namespace-nix-signing"]);
  expect(f.turboRemote.pushes).toEqual(["/unsigned/turbo"]);
  expect(f.binaryCache.pushes).toEqual([
    {
      directory: "/unsigned/nix",
      files: [`${"a".repeat(32)}.narinfo`, `${"b".repeat(32)}.narinfo`],
      signed: true,
    },
  ]);
  expect(f.written).toHaveLength(1);
  expect(verifyManifest(main, f.written[0] ?? "", repository)).toEqual({
    pnpm: { "sha512-AA==\ta@1.0.0": "1".repeat(64) },
    sections: { check: { turbo: { [task]: "2".repeat(64) } } },
  });
  expect(f.log).toEqual([
    "Pushed 1 Turbo artifacts and 2 Nix paths to the Namespace Nix cache.",
    "Signed the check section of the cache manifest.",
  ]);
});

it("pushes no path a substituter already serves, whatever the job left", async () => {
  const asked: string[][] = [];
  const f = fixture(
    { ...narinfo(program, library), ...narinfo(library) },
    {
      published: async (hashes) => {
        asked.push([...hashes]);
        return new Set(["a".repeat(32)]);
      },
    },
  );
  await sign(f.deps, "/unsigned");
  expect(asked).toEqual([["a".repeat(32), "b".repeat(32)]]);
  expect(f.binaryCache.pushes.map((push) => push.files)).toEqual([
    [`${"b".repeat(32)}.narinfo`],
  ]);
});

it("keeps the other workflows' sections of a manifest main signed", async () => {
  // Main's Test signed its section, then Check signed an older one.
  const test: Manifest = {
    pnpm: {},
    sections: { test: { turbo: { ["e".repeat(16)]: "7".repeat(64) } } },
  };
  const stored = updateManifest(
    main,
    test,
    repository,
    "check",
    report(
      { "sha512-AA==\told@1.0.0": "1".repeat(64) },
      { ["d".repeat(16)]: "6".repeat(64) },
    ),
  );
  const f = fixture(
    {
      "/unsigned/report.json": JSON.stringify(
        report({}, { [task]: "2".repeat(64) }),
      ),
    },
    { readManifest: () => stored },
  );
  await sign(f.deps, "/unsigned");
  expect(verifyManifest(main, f.written[0] ?? "", repository)).toEqual({
    pnpm: {},
    sections: {
      check: { turbo: { [task]: "2".repeat(64) } },
      test: test.sections.test,
    },
  });
});

it("starts a new manifest when the stored one is not main's", async () => {
  const branch = new FakeSigner("branch-1");
  const f = fixture(
    { "/unsigned/report.json": JSON.stringify(report()) },
    {
      readManifest: () =>
        updateManifest(
          branch,
          undefined,
          repository,
          "test",
          report({}, { [task]: "2".repeat(64) }),
        ),
    },
  );
  await sign(f.deps, "/unsigned");
  expect(verifyManifest(main, f.written[0] ?? "", repository)).toEqual({
    pnpm: {},
    sections: { check: { turbo: {} } },
  });
});

it("fails without replacing the manifest when the stored one cannot be fetched", async () => {
  const f = fixture(
    { "/unsigned/report.json": JSON.stringify(report()) },
    {
      readManifest: () => {
        throw new Error("The artifact store is down");
      },
    },
  );
  await expect(sign(f.deps, "/unsigned")).rejects.toThrow(
    "The artifact store is down",
  );
  expect(f.written).toEqual([]);
});

it("reveals no key when a cache that signs for itself gets only Nix paths", async () => {
  const binaryCache = new FakeBinaryCache(false);
  const f = fixture(narinfo(library), { binaryCache, destination: "cachix" });
  await sign(f.deps, "/unsigned");
  expect(f.runner.logins).toEqual([]);
  expect(binaryCache.pushes).toEqual([
    {
      directory: "/unsigned/nix",
      files: [`${"a".repeat(32)}.narinfo`],
      signed: false,
    },
  ]);
  expect(f.written).toEqual([]);
  expect(f.log).toEqual([
    "Pushed 0 Turbo artifacts and 1 Nix paths to cachix.",
  ]);
});

it("reveals no key and pushes nothing when the job left nothing", async () => {
  const f = fixture({});
  await sign(f.deps, "/unsigned");
  expect(f.runner.logins).toEqual([]);
  expect(f.turboRemote.pushes).toEqual([]);
  expect(f.binaryCache.pushes).toEqual([]);
  expect(f.written).toEqual([]);
});

it("refuses to sign without the cache public key", async () => {
  const f = fixture(
    { "/unsigned/report.json": JSON.stringify(report()) },
    { publicKey: "" },
  );
  await expect(sign(f.deps, "/unsigned")).rejects.toThrow(
    "Missing the cache public key",
  );
  expect(f.runner.logins).toEqual([]);
});

it("rejects a report with a malformed entry before writing the manifest", async () => {
  const f = fixture({
    "/unsigned/report.json": JSON.stringify({
      pnpm: { "../x": "1".repeat(64) },
    }),
  });
  await expect(sign(f.deps, "/unsigned")).rejects.toThrow("Invalid");
  expect(f.written).toEqual([]);
});
