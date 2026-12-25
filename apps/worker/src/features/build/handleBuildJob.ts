// Build's job: run the tests, then write what the Push jobs push. It holds
// no OIDC token: on main the output goes into the unsigned file Sign checks,
// signs and hands to the Push jobs; elsewhere it stays in dist/build.
import { copyFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { parseArgs } from "node:util";
import type { Execute } from "@quantile-co/factory-shared/server/runner/types";
import type { Context } from "../../types.ts";
import { withCaches } from "../check/handleCheckJob.ts";

const slug = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;

export interface Daemon {
  /** Image name under the Vercel project in the registry, such as `worker`. */
  readonly name: string;
  /** Nix installable that builds the image archive, such as `.#worker-image`. */
  readonly installable: string;
}

export interface Image {
  /** Package name under the owner on ghcr.io, such as `factory-web`. */
  readonly name: string;
  /** Nix installable that builds the image archive, such as `.#web-image`. */
  readonly installable: string;
}

export interface BuildOptions {
  /** Repository root. */
  readonly root: string;
  /** Directory for what the Push jobs push: `npm/` and `vcr/`. */
  readonly output: string;
  /** Package directories to pack for `Push > npm`, relative to the root. */
  readonly npm?: readonly string[];
  /** Daemon images to build for `Push > VCR`. */
  readonly daemons: readonly Daemon[];
  /** Public images to build for `Push > ghcr`. */
  readonly images?: readonly Image[];
  readonly signal?: AbortSignal;
}

// Write what each Push job pushes into the output directory: each packed npm
// tarball as `npm/<name>-<version>.tgz`, each daemon's Nix image archive as
// `vcr/<name>.image` and each public image's as `ghcr/<name>.image`. On main
// the output goes into the unsigned file Sign checks; Sign hands the Push
// jobs these files and their SHA-256s, and they run no repository code.
export async function build(
  options: BuildOptions,
  execute: Execute,
): Promise<void> {
  const { root, output, signal } = options;
  const images = options.images ?? [];
  if (
    !isAbsolute(root) ||
    !isAbsolute(output) ||
    ![options.daemons, images].every(
      (list) =>
        list.every(
          ({ name, installable }) => slug.test(name) && installable !== "",
        ) && new Set(list.map(({ name }) => name)).size === list.length,
    )
  )
    throw new Error("Invalid build options");
  rmSync(output, { recursive: true, force: true });
  for (const relative of options.npm ?? []) {
    const directory = join(root, relative);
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
  for (const [kind, list] of [
    ["vcr", options.daemons],
    ["ghcr", images],
  ] as const) {
    if (list.length === 0) continue;
    const directory = join(output, kind);
    mkdirSync(directory, { recursive: true });
    for (const { name, installable } of list) {
      const archive = await execute(
        "nix",
        ["build", installable, "--no-link", "--print-out-paths"],
        { signal, inheritStderr: true, cwd: root },
      );
      if (!isAbsolute(archive) || /\s/.test(archive))
        throw new Error("Expected one Nix image output");
      copyFileSync(archive, join(directory, `${name}.image`));
      console.log(`Built ${name} from ${archive}`);
    }
  }
  // Packing and building must leave the checkout as committed.
  await execute("git", ["diff", "--exit-code", "HEAD"], {
    signal,
    inheritStderr: true,
    cwd: root,
  });
}

export const usage =
  "Usage: build [--npm <directory>]... [--daemon <name>=<installable>]... [--ghcr <name>=<installable>]... | volume [nix] | sign | push npm|vcr|ghcr";

const pairs = (values: readonly string[]) =>
  values.map((value) => {
    const [name = "", installable = ""] = value.split(/=(.*)/s);
    return { name, installable };
  });

/** Build's job: `pnpm run test`, then pack and build what Push pushes. */
export async function handleBuildJob(context: Context): Promise<void> {
  const { positionals, values } = parseArgs({
    args: [...context.args],
    allowPositionals: true,
    options: {
      npm: { type: "string", multiple: true, default: [] },
      daemon: { type: "string", multiple: true, default: [] },
      ghcr: { type: "string", multiple: true, default: [] },
    },
  });
  if (positionals.length > 0) throw new Error(usage);
  const { runner, signal, caches } = context;
  await withCaches(context, async (env) => {
    await runner.script("test", env, signal);
    const root = runner.identity.workspace;
    await build(
      {
        root,
        output:
          caches.unsigned === ""
            ? join(root, "dist/build")
            : join(caches.unsigned, "push"),
        npm: values.npm,
        daemons: pairs(values.daemon),
        images: pairs(values.ghcr),
        signal,
      },
      runner.execute,
    );
  });
}
