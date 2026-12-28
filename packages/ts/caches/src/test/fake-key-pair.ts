// A fresh cache key pair for tests, in Nix's format:
// name:base64(seed and public key) and name:base64(public key).
import { generateKeyPairSync } from "node:crypto";

export function fakeKeyPair(name = "main-1"): {
  publicKey: string;
  secret: string;
} {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const d = Buffer.from(
    privateKey.export({ format: "jwk" }).d ?? "",
    "base64url",
  );
  const x = Buffer.from(
    publicKey.export({ format: "jwk" }).x ?? "",
    "base64url",
  );
  return {
    publicKey: `${name}:${x.toString("base64")}`,
    secret: `${name}:${Buffer.concat([d, x]).toString("base64")}`,
  };
}
