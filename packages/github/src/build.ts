import { createHash } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import type { Execute } from "./index.ts";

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
  /** Directory Build uploads; the `npm` and `vcr` jobs read its subdirectories. */
  readonly output: string;
  /** Package directory to pack for the `npm` job, relative to the root. */
  readonly npm?: string;
  /** Daemon images to build for the `vcr` job. */
  readonly daemons: readonly Daemon[];
  /** GitHub step outputs file; receives the npm tag, file and digest. */
  readonly githubOutput?: string;
  readonly signal?: AbortSignal;
}

// Write what each enabled target publishes into the output directory: the
// packed npm tarball and its SHA-256 digest under `npm/`, and each daemon's
// Nix image archive under `vcr/<name>.image`. Build runs this without an
// OIDC token; the `npm` and `vcr` jobs publish these bytes with pinned tools
// and never run repository code.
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
    const short = basename(name);
    const file = `${short}-${version}.tgz`;
    const npm = join(output, "npm");
    mkdirSync(npm, { recursive: true });
    await execute("pnpm", ["pack", "--out", join(npm, file)], {
      signal,
      inheritStderr: true,
      cwd: directory,
    });
    const sha256 = createHash("sha256")
      .update(readFileSync(join(npm, file)))
      .digest("hex");
    writeFileSync(join(npm, `${file}.sha256`), `${sha256}  ${file}\n`);
    console.log(`Packed ${file} (sha256 ${sha256})`);
    // The release and npm jobs check the bytes they receive against this.
    if (options.githubOutput !== undefined && options.githubOutput !== "")
      appendFileSync(
        options.githubOutput,
        `tag=${short}-v${version}\nfile=${file}\nsha256=${sha256}\n`,
      );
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
