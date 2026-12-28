// The container images Build builds: a Nix installable that produces an
// image archive, and the name the image has in its registry.

/** A registry slug: lowercase letters, digits and inner hyphens. */
export const slug = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/u;

/** An image to build, for `Push > VCR` (a daemon) or `Push > ghcr`. */
export interface Image {
  /**
   * The image's name in its registry: under the Vercel project, such as
   * `worker`, or under the owner on ghcr.io, such as `factory-web`.
   */
  readonly name: string;
  /** Nix installable that builds the image archive, such as `.#web-image`. */
  readonly installable: string;
}

/** Whether every image has a slug for a name, an installable, and a name of its own. */
export function areImages(images: readonly Image[]): boolean {
  return (
    images.every(
      ({ name, installable }) => slug.test(name) && installable !== "",
    ) && new Set(images.map(({ name }) => name)).size === images.length
  );
}

/** The file Build writes an image's archive to, and a Push job pushes. */
export function imageFile(name: string): string {
  return `${name}.image`;
}

/** The image name in `file`, which must be `<slug>.image`. */
export function imageName(file: string): string {
  const image = file.replace(/\.image$/u, "");
  if (!file.endsWith(".image") || !slug.test(image))
    throw new Error(`Invalid image name ${file}`);
  return image;
}
