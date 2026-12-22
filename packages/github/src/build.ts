import { copyFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import type { Execute } from "#index.ts";

const slug = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;

export interface Daemon {
  /** Image name under the Vercel project in the registry, such as `worker`. */
  readonly name: string;
  /** Nix installable that builds the image archive, such as `.#worker-image`. */
  readonly installable: string;
}

export interface BuildOptions {
  /** Repository root. */
  readonly root: string;
  /** Directory for what the Push jobs push: `npm/` and `vcr/`. */
  readonly output: string;
  /** Package directory to pack for `Push > npm`, relative to the root. */
  readonly npm?: string;
  /** Daemon images to build for `Push > VCR`. */
  readonly daemons: readonly Daemon[];
  readonly signal?: AbortSignal;
}

// Write what each Push job pushes into the output directory: the packed npm
// tarball as `npm/<name>-<version>.tgz` and each daemon's Nix image archive
// as `vcr/<name>.image`. Build runs this without an OIDC token. On main the
// output goes into the unsigned file Sign checks; Sign hands the Push jobs these
// files and their SHA-256s, and they run no repository code.
export async function build(
  options: BuildOptions,
  execute: Execute,
): Promise<void> {
  const { root, output, signal } = options;
  if (
    !isAbsolute(root) ||
    !isAbsolute(output) ||
    !options.daemons.every(
      ({ name, installable }) => slug.test(name) && installable !== "",
    ) ||
    new Set(options.daemons.map(({ name }) => name)).size !==
      options.daemons.length
  )
    throw new Error("Invalid build options");
  rmSync(output, { recursive: true, force: true });
  if (options.npm !== undefined) {
    const directory = join(root, options.npm);
    // A package manifest has a name and a version.
    const { name, version } = JSON.parse(
      readFileSync(join(directory, "package.json"), "utf8"),
    ) as { name: string; version: string };
    const file = `${basename(name)}-${version}.tgz`;
    const npm = join(output, "npm");
    mkdirSync(npm, { recursive: true });
    await execute("pnpm", ["pack", "--out", join(npm, file)], {
      signal,
      inheritStderr: true,
      cwd: directory,
    });
    console.log(`Packed ${file}`);
  }
  if (options.daemons.length > 0) {
    const vcr = join(output, "vcr");
    mkdirSync(vcr, { recursive: true });
    for (const daemon of options.daemons) {
      const archive = await execute(
        "nix",
        ["build", daemon.installable, "--no-link", "--print-out-paths"],
        { signal, inheritStderr: true, cwd: root },
      );
      if (!isAbsolute(archive) || /\s/.test(archive))
        throw new Error("Expected one Nix image output");
      copyFileSync(archive, join(vcr, `${daemon.name}.image`));
      console.log(`Built ${daemon.name} from ${archive}`);
    }
  }
  // Packing and building must leave the checkout as committed.
  await execute("git", ["diff", "--exit-code", "HEAD"], {
    signal,
    inheritStderr: true,
    cwd: root,
  });
}
