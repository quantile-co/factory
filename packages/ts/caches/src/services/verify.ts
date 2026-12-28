// Before a job reads its caches: check the volume's caches against main's
// signed manifest. Any branch can write the volume, so each cache keeps only
// what the manifest names or what matches its own content hash; without a
// manifest main signed, the caches are emptied.
import {
  type Envelope,
  type Manifest,
  manifestMessage,
  parseManifest,
} from "../types/manifest.ts";
import type { Cache } from "./cache.ts";
import type { Verifier } from "./signer.ts";

/** The manifest in `text` if this repository's main signed it. */
export function verifyManifest(
  verifier: Verifier,
  text: string,
  repository: string,
): Manifest | undefined {
  try {
    // Each field is checked before use.
    const envelope = JSON.parse(text) as Partial<Envelope>;
    if (
      envelope.repository !== repository ||
      typeof envelope.list !== "string" ||
      typeof envelope.signature !== "string" ||
      !verifier.verify(
        manifestMessage(repository, verifier.digest(envelope.list)),
        envelope.signature,
      )
    )
      return undefined;
    return parseManifest(envelope.list);
  } catch {
    return undefined;
  }
}

/** Where main's signed manifest is and whose signature it needs. */
export interface SignedManifest {
  readonly repository: string;
  /**
   * The manifest as stored, or undefined if there is none. Any other failure
   * to fetch it throws.
   */
  readonly read: () => string | undefined;
  /** The cache public key's verifier, made only when there is a manifest. */
  readonly verifier: () => Verifier;
}

export interface VerifyDeps {
  /** The caches to check, in order. */
  readonly caches: readonly Cache[];
  /** Main's manifest; without it, as for /nix, each cache checks itself alone. */
  readonly manifest?: SignedManifest;
  readonly log: (message: string) => void;
}

export function verify({ caches, manifest, log }: VerifyDeps): void {
  let trusted: Manifest | undefined;
  if (manifest !== undefined) {
    try {
      const text = manifest.read();
      if (text !== undefined)
        trusted = verifyManifest(
          manifest.verifier(),
          text,
          manifest.repository,
        );
    } catch (error) {
      log(error instanceof Error ? error.message : String(error));
    }
    log(
      trusted === undefined
        ? "No cache manifest that main signed for this repository; emptying the caches."
        : "Checking the caches against main's signed manifest.",
    );
  }
  for (const cache of caches) log(cache.verify(trusted));
}
