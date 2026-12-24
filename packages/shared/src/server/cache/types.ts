// The cache store's contracts: what the signed cache manifest holds, how it
// is signed, and the remote caches Sign pushes to. Each cache's file beside
// this one implements its part; namespace.ts and cachix.ts are the platforms.
export type Entries = Record<string, string>;
/** What one workflow's job that runs repository code used on main. */
export interface Section {
  /** Turbo task hash → SHA-256 of its `.tar.zst`. */
  readonly turbo: Readonly<Entries>;
  /** Go build action ID → output ID. */
  readonly go: Readonly<Entries>;
  /** Path in uv's cache → SHA-256 of a file, link or unpacked wheel. */
  readonly uv: Readonly<Entries>;
}
/** What that job reports to its Sign job. */
export interface Report extends Section {
  /** pnpm index row key → SHA-256 of the row's canonical form. */
  readonly pnpm: Readonly<Entries>;
}
export interface Manifest {
  readonly pnpm: Readonly<Entries>;
  /** One section per workflow, by name; each Sign replaces only its own. */
  readonly sections: Readonly<Record<string, Section>>;
}

/** Signs a message with the cache signing key: `name:base64(signature)`. */
export type Signer = (message: string) => string;
/** Checks a signature against the cache public key. */
export type Verifier = (message: string, signature: string) => boolean;

/** One narinfo Sign pushes, read from the unsigned file's Nix binary cache. */
export interface NarInfo {
  readonly file: string;
  readonly fields: ReadonlyMap<string, string>;
  readonly text: string;
}

/** A remote Nix binary cache Sign pushes to. */
export interface NixCache {
  /** Whether pushing needs the cache signing key; Cachix signs with its own. */
  readonly signs: boolean;
  /** Push NARs from `directory` and their narinfos, signed with `signer` if given. */
  readonly push: (
    directory: string,
    infos: readonly NarInfo[],
    signer?: Signer,
  ) => Promise<void>;
}

/** Where a remote Turbo cache is and a token for it. */
export interface TurboCache {
  readonly api: string;
  readonly team: string;
  readonly token: string;
}
