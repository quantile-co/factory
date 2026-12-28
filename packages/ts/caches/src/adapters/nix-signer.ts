// The cache signing key, an Ed25519 Nix key, which only Sign reveals, and
// the public key every reader checks against. Keys are Nix keys:
// name:base64(64-byte Ed25519 secret) and name:base64(32-byte public key).
// Signatures are name:base64(signature).
import {
  createPrivateKey,
  createPublicKey,
  type KeyObject,
  sign,
  verify,
} from "node:crypto";
import type { Signer, Verifier } from "../services/signer.ts";
import { sha256 } from "./node-volume.ts";

/** Checks signatures against the cache public key `publicKey`. */
export class NixVerifier implements Verifier {
  readonly #name: string;
  readonly #key: KeyObject;

  constructor(publicKey: string) {
    const trimmed = publicKey.trim();
    const separator = trimmed.indexOf(":");
    const raw = Buffer.from(trimmed.slice(separator + 1), "base64");
    if (separator < 1 || raw.length !== 32)
      throw new Error("Invalid cache public key");
    this.#name = trimmed.slice(0, separator);
    this.#key = createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: raw.toString("base64url") },
      format: "jwk",
    });
  }

  digest(data: string | Readonly<Uint8Array>): string {
    return sha256(data);
  }

  verify(message: string, signature: string): boolean {
    const [name, value, extra] = signature.split(":");
    return (
      name === this.#name &&
      value !== undefined &&
      extra === undefined &&
      verify(
        null,
        Buffer.from(message),
        this.#key,
        Buffer.from(value, "base64"),
      )
    );
  }
}

/** Signs with the signing key `secret`, which must be `publicKey`'s. */
export class NixSigner extends NixVerifier implements Signer {
  readonly #name: string;
  readonly #key: KeyObject;

  constructor(secret: string, publicKey: string) {
    super(publicKey);
    const separator = secret.indexOf(":");
    const raw = Buffer.from(secret.slice(separator + 1), "base64");
    if (separator < 1 || raw.length !== 64)
      throw new Error("Invalid cache signing key");
    this.#name = secret.slice(0, separator);
    this.#key = createPrivateKey({
      key: {
        kty: "OKP",
        crv: "Ed25519",
        d: raw.subarray(0, 32).toString("base64url"),
        x: raw.subarray(32).toString("base64url"),
      },
      format: "jwk",
    });
    // createPublicKey exports the key the seed derives, not the stored half.
    const derived =
      createPublicKey(this.#key).export({ format: "jwk" }).x ?? "";
    if (
      `${this.#name}:${Buffer.from(derived, "base64url").toString("base64")}` !==
      publicKey.trim()
    )
      throw new Error(
        "The cache signing key does not match the cache public key",
      );
  }

  sign(message: string): string {
    return `${this.#name}:${sign(null, Buffer.from(message), this.#key).toString("base64")}`;
  }
}
