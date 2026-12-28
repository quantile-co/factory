// The signed area holds what only Sign writes: the cache manifest, and the
// files Build's Push jobs push, under pushKey. Sign copies each such file
// from the unsigned file it checked and passes the Push jobs each one's
// SHA-256; a Push job checks its download against that hash.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { ArtifactStore } from "../services/artifact-store.ts";
import { pushKey } from "../types/artifact-key.ts";

/** What Sign passes a Push job: each file's name to its SHA-256. */
export type SignedHashes = Readonly<Record<string, string>>;

function sha256(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

/**
 * Copy each `files` entry, `<kind>/<name>` to a local path, into the signed
 * area under the commit's push key; returns each one's SHA-256.
 */
export function writeSigned(
  store: ArtifactStore,
  repository: string,
  commit: string,
  files: Readonly<Record<string, string>>,
): SignedHashes {
  const hashes: Record<string, string> = {};
  for (const [name, file] of Object.entries(files)) {
    hashes[name] = sha256(file);
    store.upload(
      "signed",
      `${pushKey(repository, commit)}/${name}`,
      file,
      "168h",
    );
  }
  return hashes;
}

/** One file Sign wrote for a commit, with the SHA-256 Sign passed for it. */
export interface SignedFile {
  /** `owner/name`. */
  readonly repository: string;
  readonly commit: string;
  /** `<kind>/<name>`. */
  readonly name: string;
  readonly sha256: string;
}

/**
 * Download `signed` from its commit's push key into `work` and check it
 * against its SHA-256; returns the local path.
 */
export function readSigned(
  store: ArtifactStore,
  signed: SignedFile,
  work: string,
): string {
  const { repository, commit, name } = signed;
  const file = join(work, basename(name));
  if (!store.download("signed", `${pushKey(repository, commit)}/${name}`, file))
    throw new Error(`Sign left no ${name}`);
  if (sha256(file) !== signed.sha256)
    throw new Error(`${name} does not match the SHA-256 Sign passed`);
  return file;
}
