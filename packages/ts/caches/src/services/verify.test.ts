import { expect, it } from "vitest";
import { FakeCache } from "../adapters/fakes/fake-cache.ts";
import { FakeSigner } from "../adapters/fakes/fake-signer.ts";
import { type Manifest, manifestMessage } from "../types/manifest.ts";
import { verify, verifyManifest } from "./verify.ts";

const repository = "quantile-co/factory";
const manifest: Manifest = {
  pnpm: { "sha512-AA==\ta@1.0.0": "1".repeat(64) },
  sections: { check: { turbo: { ["a".repeat(16)]: "b".repeat(64) } } },
};
const main = new FakeSigner("main-1");

function envelope(
  signer: FakeSigner,
  signedFor = repository,
  list = JSON.stringify(manifest),
): { repository: string; list: string; signature: string } {
  return {
    repository: signedFor,
    list,
    signature: signer.sign(manifestMessage(signedFor, signer.digest(list))),
  };
}

it("accepts only a manifest main signed for this repository", () => {
  const signed = envelope(main);
  expect(verifyManifest(main, JSON.stringify(signed), repository)).toEqual(
    manifest,
  );
  // Another repository's manifest, whether read here or relabelled.
  expect(
    verifyManifest(main, JSON.stringify(signed), "quantile-co/handbook"),
  ).toBe(undefined);
  expect(
    verifyManifest(
      main,
      JSON.stringify({ ...signed, repository: "quantile-co/handbook" }),
      "quantile-co/handbook",
    ),
  ).toBe(undefined);
  // Another key.
  expect(
    verifyManifest(
      main,
      JSON.stringify(envelope(new FakeSigner("branch-1"))),
      repository,
    ),
  ).toBe(undefined);
  // A list edited after signing.
  expect(
    verifyManifest(
      main,
      JSON.stringify({
        ...signed,
        list: signed.list.replace("b".repeat(64), "c".repeat(64)),
      }),
      repository,
    ),
  ).toBe(undefined);
  // A signed list that is not a manifest, and text that is not JSON.
  expect(
    verifyManifest(
      main,
      JSON.stringify(envelope(main, repository, "{}")),
      repository,
    ),
  ).toBe(undefined);
  expect(verifyManifest(main, "not json", repository)).toBe(undefined);
});

function caches(): FakeCache[] {
  return [new FakeCache({ name: "pnpm" }), new FakeCache({ name: "Turbo" })];
}

it("checks every cache against main's signed manifest", () => {
  const all = caches();
  const log: string[] = [];
  verify({
    caches: all,
    manifest: {
      repository,
      read: () => JSON.stringify(envelope(main)),
      verifier: () => main,
    },
    log: (message) => log.push(message),
  });
  expect(all.map((cache) => cache.verified)).toEqual([[manifest], [manifest]]);
  expect(log).toEqual([
    "Checking the caches against main's signed manifest.",
    "pnpm: checked.",
    "Turbo: checked.",
  ]);
});

it("empties the caches when no manifest is stored, signed by main or readable", () => {
  const unsigned = JSON.stringify(envelope(new FakeSigner("branch-1")));
  const reads: (() => string | undefined)[] = [
    () => undefined,
    () => unsigned,
    () => {
      throw new Error("The artifact store is down");
    },
  ];
  for (const read of reads) {
    const all = caches();
    const log: string[] = [];
    verify({
      caches: all,
      manifest: { repository, read, verifier: () => main },
      log: (message) => log.push(message),
    });
    expect(all.map((cache) => cache.verified)).toEqual([
      [undefined],
      [undefined],
    ]);
    expect(log).toContain(
      "No cache manifest that main signed for this repository; emptying the caches.",
    );
  }
});

it("says why the manifest could not be read", () => {
  const log: string[] = [];
  verify({
    caches: [],
    manifest: {
      repository,
      read: () => {
        throw new Error("The artifact store is down");
      },
      verifier: () => main,
    },
    log: (message) => log.push(message),
  });
  expect(log[0]).toBe("The artifact store is down");
});

it("makes no verifier and mentions no manifest when a cache checks itself alone", () => {
  const nix = new FakeCache({ name: "Nix" });
  const log: string[] = [];
  verify({ caches: [nix], log: (message) => log.push(message) });
  expect(nix.verified).toEqual([undefined]);
  expect(log).toEqual(["Nix: checked."]);
});
