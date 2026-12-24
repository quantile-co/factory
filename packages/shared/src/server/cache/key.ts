// The cache signing key, an Ed25519 Nix key, which only Sign reveals, and
// the public key every reader checks against.
import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import type { Signer, Verifier } from "./types.ts";

// Keys are Nix keys: name:base64(64-byte Ed25519 secret) and
// name:base64(32-byte public key). Signatures are name:base64(signature).
export function keySigner(secret: string, publicKey: string): Signer {
  const separator = secret.indexOf(":");
  const name = secret.slice(0, separator);
  const raw = Buffer.from(secret.slice(separator + 1), "base64");
  if (separator < 1 || raw.length !== 64)
    throw new Error("Invalid cache signing key");
  const key = createPrivateKey({
    key: {
      kty: "OKP",
      crv: "Ed25519",
      d: raw.subarray(0, 32).toString("base64url"),
      x: raw.subarray(32).toString("base64url"),
    },
    format: "jwk",
  });
  // createPublicKey exports the key the seed derives, not the stored half.
  const derived = createPublicKey(key).export({ format: "jwk" }).x ?? "";
  if (
    `${name}:${Buffer.from(derived, "base64url").toString("base64")}` !==
    publicKey.trim()
  )
    throw new Error(
      "The cache signing key does not match the cache public key",
    );
  return (message) =>
    `${name}:${sign(null, Buffer.from(message), key).toString("base64")}`;
}
export function keyVerifier(publicKey: string): Verifier {
  const trimmed = publicKey.trim();
  const separator = trimmed.indexOf(":");
  const name = trimmed.slice(0, separator);
  const raw = Buffer.from(trimmed.slice(separator + 1), "base64");
  if (separator < 1 || raw.length !== 32)
    throw new Error("Invalid cache public key");
  const key = createPublicKey({
    key: { kty: "OKP", crv: "Ed25519", x: raw.toString("base64url") },
    format: "jwk",
  });
  return (message, signature) => {
    const [tagName, value, extra] = signature.split(":");
    return (
      tagName === name &&
      value !== undefined &&
      extra === undefined &&
      verify(null, Buffer.from(message), key, Buffer.from(value, "base64"))
    );
  };
}
