// The cache signing key, as the services see it. Every reader checks
// signatures against the public key; only Sign reveals the secret half.

/** Checks signatures against the cache public key. */
export interface Verifier {
  /** SHA-256 of `data`, in hex: what a signature covers in place of the data. */
  readonly digest: (data: string | Readonly<Uint8Array>) => string;
  /** Whether `signature`, `name:base64(signature)`, is the key's for `message`. */
  readonly verify: (message: string, signature: string) => boolean;
}

/** Signs with the cache signing key, and verifies what it signed. */
export interface Signer extends Verifier {
  /** `name:base64(signature)` of `message`. */
  readonly sign: (message: string) => string;
}
