// The artifact store: blobs one job leaves for a later job of the same run.
// It has two areas. Any job writes `unsigned`, so a reader trusts a blob
// there only if it matches a SHA-256 the writing job passed as a job output.
// Only Sign writes `signed`. namespace.ts implements the store.
import type { Login } from "../runner/types.ts";

export type Area = "unsigned" | "signed";

export interface ArtifactStore {
  /** Copy `key` in `area` to `file`; false if there is no such blob. */
  readonly download: (area: Area, key: string, file: string) => boolean;
  /** Store `file` at `key` in `area`, deleted after `expires`, such as 24h. */
  readonly upload: (
    area: Area,
    key: string,
    file: string,
    expires?: string,
  ) => void;
  /** The same store, acting with what `login` grants. */
  readonly as: (login: Login) => ArtifactStore;
}

function name(repository: string): string {
  const result = repository.split("/")[1] ?? "";
  if (!/^[\w.-]+$/.test(result)) throw new Error("Invalid repository");
  return result;
}

/** `<repository name>/<run>`: a run's unsigned file. */
export function unsignedKey(repository: string, run: string): string {
  if (!/^[0-9]+$/.test(run)) throw new Error("Invalid run");
  return `${name(repository)}/${run}`;
}
/** `<repository name>/push/<commit>`: what Sign hands Build's Push jobs. */
export function pushKey(repository: string, commit: string): string {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("Invalid commit");
  return `${name(repository)}/push/${commit}`;
}
/** `<repository name>/cache.json`: main's signed cache manifest. */
export function manifestKey(repository: string): string {
  return `${name(repository)}/cache.json`;
}
