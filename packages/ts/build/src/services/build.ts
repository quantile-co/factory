// Write what each Push job pushes into the output directory: each packed
// npm tarball as `npm/<name>-<version>.tgz`, each daemon's Nix image archive
// as `vcr/<name>.image` and each public image's as `ghcr/<name>.image`. On
// main the output goes into the unsigned file Sign checks; Sign passes the
// Push jobs these files and their SHA-256s, and they run no repository code.
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import { type BuildOptions, isBuildable } from "../types/build-options.ts";
import { imageFile } from "../types/image.ts";
import { pushableKey } from "../types/pushable.ts";
import type { Packager } from "./packager.ts";

export interface BuildDeps {
  readonly packager: Packager;
  readonly log: (message: string) => void;
}

export async function build(
  { packager, log }: BuildDeps,
  options: BuildOptions,
  signal?: AbortSignal,
): Promise<void> {
  if (!isBuildable(options))
    throw new AppError("invalid", "Invalid build options");
  const { output } = options;
  packager.clear(output);
  for (const directory of options.npm) {
    const file = await packager.pack(
      directory,
      `${output}/${pushableKey("npm", "")}`,
      signal,
    );
    log(`Packed ${file}`);
  }
  for (const [kind, images] of [
    ["vcr", options.daemons],
    ["ghcr", options.images],
  ] as const)
    for (const { name, installable } of images) {
      const archive = await packager.image(
        installable,
        `${output}/${pushableKey(kind, imageFile(name))}`,
        signal,
      );
      log(`Built ${name} from ${archive}`);
    }
  // Packing and building must leave the checkout as committed.
  await packager.unchanged(signal);
}
