// What a Push job pushes. Build's job leaves each file under push/ in the
// unsigned file: npm/<file>.tgz, vcr/<daemon>.image and ghcr/<image>.image.
// Sign copies each into the signed area, which only Sign writes, and passes
// the Push jobs each file's SHA-256 as a job output; a Push job checks every
// download against it.

/** The registries Build pushes to, each with its own Push job. */
export const registryKinds = ["npm", "vcr", "ghcr"] as const;
export type RegistryKind = (typeof registryKinds)[number];

/** One file a Push job pushes: its name, and the SHA-256 Sign passed. */
export interface Pushable {
  readonly name: string;
  readonly sha256: string;
}

/** A pushable file a Push job downloaded and checked against its SHA-256. */
export interface Checked {
  readonly name: string;
  /** Where the file is now. */
  readonly file: string;
}

/** The key Sign passes a file's SHA-256 under, and stores the file at. */
export function pushableKey(kind: RegistryKind, name: string): string {
  return `${kind}/${name}`;
}

/** The file a packed npm package is pushed as: its short name and version. */
export function tarballName(name: string, version: string): string {
  return `${name.split("/").at(-1) ?? ""}-${version}.tgz`;
}

/**
 * The files Sign passed for `kind`'s Push job. `output` is Sign's job
 * output, a JSON object of `<kind>/<name>` to SHA-256.
 */
export function parsePushables(output: string, kind: RegistryKind): Pushable[] {
  if (output === "") throw new Error("Sign passed nothing to push");
  const hashes: unknown = JSON.parse(output);
  if (typeof hashes !== "object" || hashes === null || Array.isArray(hashes))
    throw new Error("Sign's push output is not a JSON object");
  const prefix = pushableKey(kind, "");
  return Object.entries(hashes)
    .filter(([key]) => key.startsWith(prefix))
    .map(([key, sha256]: readonly [string, unknown]) => {
      const name = key.slice(prefix.length);
      if (
        !/^[\w@+.=-]+$/u.test(name) ||
        typeof sha256 !== "string" ||
        !/^[0-9a-f]{64}$/u.test(sha256)
      )
        throw new Error(`Invalid push entry ${key}`);
      return { name, sha256 };
    });
}
