import { expect, it } from "vitest";
import { fakeKeyPair } from "./fakes/fake-key-pair.ts";
import { NixSigner, NixVerifier } from "./nix-signer.ts";

const main = fakeKeyPair("main-1");

it("verifies only what the key with this name and public half signed", () => {
  const signer = new NixSigner(main.secret, main.publicKey);
  const signature = signer.sign("message");
  expect(signature).toMatch(/^main-1:[A-Za-z0-9+/]{86}==$/);
  const verifier = new NixVerifier(`${main.publicKey}\n`);
  expect(verifier.verify("message", signature)).toBe(true);
  expect(signer.verify("message", signature)).toBe(true);
  expect(verifier.verify("another message", signature)).toBe(false);
  // The same name on another key, and this key under another name.
  const other = fakeKeyPair("main-1");
  expect(new NixVerifier(other.publicKey).verify("message", signature)).toBe(
    false,
  );
  expect(
    verifier.verify("message", signature.replace("main-1:", "main-2:")),
  ).toBe(false);
  expect(verifier.verify("message", `${signature}:extra`)).toBe(false);
  expect(verifier.verify("message", "main-1")).toBe(false);
});

it("digests text and bytes as SHA-256 in hex", () => {
  const verifier = new NixVerifier(main.publicKey);
  const digest =
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  expect(verifier.digest("abc")).toBe(digest);
  expect(verifier.digest(Buffer.from("abc"))).toBe(digest);
});

it("rejects a malformed key and a signing key that is not the public key's", () => {
  expect(() => new NixVerifier("main-1")).toThrow("Invalid cache public key");
  expect(() => new NixVerifier("main-1:AAAA")).toThrow(
    "Invalid cache public key",
  );
  expect(() => new NixSigner("main-1:AAAA", main.publicKey)).toThrow(
    "Invalid cache signing key",
  );
  const other = fakeKeyPair("main-1");
  expect(() => new NixSigner(other.secret, main.publicKey)).toThrow(
    "The cache signing key does not match the cache public key",
  );
  // The right key under another name.
  expect(
    () =>
      new NixSigner(main.secret.replace("main-1:", "main-2:"), main.publicKey),
  ).toThrow("The cache signing key does not match the cache public key");
});
