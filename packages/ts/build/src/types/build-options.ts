// What Build's job is asked to build: the npm packages to pack and the
// images to build, as the workflow passes them on the command line.
import { areImages, type Image } from "./image.ts";

export interface BuildOptions {
  /** Repository root. */
  readonly root: string;
  /** Directory for what the Push jobs push: `npm/`, `vcr/` and `ghcr/`. */
  readonly output: string;
  /** Package directories to pack for `Push > npm`, relative to the root. */
  readonly npm: readonly string[];
  /** Daemon images to build for `Push > VCR`. */
  readonly daemons: readonly Image[];
  /** Public images to build for `Push > ghcr`. */
  readonly images: readonly Image[];
}

export const usage =
  "Usage: build [--npm <directory>]... [--daemon <name>=<installable>]... [--ghcr <name>=<installable>]... | volume [nix] | sign | push npm|vcr|ghcr";

function image(value: string): Image {
  const at = value.indexOf("=");
  return at === -1
    ? { name: value, installable: "" }
    : { name: value.slice(0, at), installable: value.slice(at + 1) };
}

/**
 * What the job's arguments ask for. Each option may repeat, and takes its
 * value as the next argument or after `=`.
 */
export function parseBuildArguments(
  args: readonly string[],
): Pick<BuildOptions, "npm" | "daemons" | "images"> {
  const values: Record<"npm" | "daemon" | "ghcr", string[]> = {
    npm: [],
    daemon: [],
    ghcr: [],
  };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    const [, name, inline] =
      /^--(npm|daemon|ghcr)(?:=(.*))?$/su.exec(arg) ?? [];
    if (name !== "npm" && name !== "daemon" && name !== "ghcr")
      throw new Error(usage);
    if (inline === undefined) index += 1;
    const value = inline ?? args[index];
    if (value === undefined) throw new Error(usage);
    values[name].push(value);
  }
  return {
    npm: values.npm,
    daemons: values.daemon.map(image),
    images: values.ghcr.map(image),
  };
}

/** Whether the options name absolute directories and well-formed images. */
export function isBuildable(options: BuildOptions): boolean {
  return (
    options.root.startsWith("/") &&
    options.output.startsWith("/") &&
    areImages(options.daemons) &&
    areImages(options.images)
  );
}
