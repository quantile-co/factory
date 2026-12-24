// The registry store: outside registries that Build's Push jobs push to.
// Each push takes files Sign handed over, which the Push job already checked
// against the SHA-256s Sign passed. npm.ts, vcr.ts and ghcr.ts implement it.

/** A file to push: its name as Sign handed it over, and where it is now. */
export interface Pushable {
  readonly name: string;
  readonly file: string;
}

export interface Registry {
  /** Push `files` for `commit`; returns what it pushed, for the job summary. */
  readonly push: (
    files: readonly Pushable[],
    commit: string,
  ) => Promise<readonly string[]>;
  /** What happens after the push, for the job summary. */
  readonly next: string;
}

/** A registry slug: lowercase letters, digits and inner hyphens. */
export const slug = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;

/** The image name in `name`, which must be `<slug>.image`. */
export function imageName(name: string): string {
  const image = name.replace(/\.image$/, "");
  if (!name.endsWith(".image") || !slug.test(image))
    throw new Error(`Invalid image name ${name}`);
  return image;
}
