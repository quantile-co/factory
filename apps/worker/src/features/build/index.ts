// Build's entry point and its packing step, run from the pinned Factory
// source. Build runs the tests, then writes what the Push jobs push. It holds
// no OIDC token: on main the output goes into the unsigned file Sign checks,
// signs and hands to the Push jobs; elsewhere it stays in dist/build.
//   index.ts [--npm <directory>]... [--daemon <name>=<installable>]... [--ghcr <name>=<installable>]...
//   index.ts volume nix | volume | sign
//   index.ts push npm | push vcr | push ghcr
import { copyFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { parseArgs } from "node:util";
import {
  githubIdentity,
  requireSignedCommit,
  runEntryPoint,
  withWork,
} from "../../adapters/github.ts";
import { namespace } from "../../adapters/namespace.ts";
import { checkNix } from "../../cache/nix.ts";
import { sign } from "../../steps/sign.ts";
import { processRunner, runTask, withNixCache } from "../../steps/task.ts";
import { checkVolume } from "../../steps/volume.ts";
import type { Execute } from "../../types.ts";
import { pushGhcr, pushNpm, pushVcr } from "./push.ts";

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
// `vcr/<name>.image` and each public image's as `ghcr/<name>.image`. Build runs this without an OIDC token. On main the
// output goes into the unsigned file Sign checks; Sign hands the Push jobs these
// files and their SHA-256s, and they run no repository code.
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

export async function main(
  args: readonly string[],
  signal: AbortSignal,
): Promise<void> {
  const env = process.env;
  const identity = githubIdentity(env);
  const runner = (work: string) => namespace(env, work, identity);
  const command = args.join(" ");
  if (command === "volume nix")
    console.log(
      checkNix(
        "/",
        join(env.RUNNER_TEMP ?? "", "nix-static"),
        env.QUANTILE_FACTORY_TRUSTED_KEYS ?? "",
      ),
    );
  else if (command === "volume")
    await withWork(env, (work) => checkVolume(runner(work), env));
  else if (command === "sign")
    await withWork(env, async (work) => sign(runner(work), env, work));
  else if (
    command === "push npm" ||
    command === "push vcr" ||
    command === "push ghcr"
  ) {
    const push = {
      "push npm": pushNpm,
      "push vcr": pushVcr,
      "push ghcr": pushGhcr,
    }[command];
    const host = {
      identity,
      requireSignedCommit: async (sha: string) =>
        requireSignedCommit(env, env.GITHUB_REPOSITORY ?? "", sha),
    };
    await withWork(env, async (work) => push(runner(work), host, env, work));
  } else {
    const { positionals, values } = parseArgs({
      args: [...args],
      allowPositionals: true,
      options: {
        npm: { type: "string", multiple: true, default: [] },
        daemon: { type: "string", multiple: true, default: [] },
        ghcr: { type: "string", multiple: true, default: [] },
      },
    });
    if (positionals.length > 0)
      throw new Error(
        "Usage: index.ts [--npm <directory>]... [--daemon <name>=<installable>]... [--ghcr <name>=<installable>]... | volume [nix] | sign | push npm|vcr|ghcr",
      );
    await withNixCache(
      async (environment) => {
        await runTask("test", environment, signal);
        const execute = processRunner(environment);
        const root = await execute("git", ["rev-parse", "--show-toplevel"]);
        const unsigned = env.QUANTILE_FACTORY_UNSIGNED_DIR ?? "";
        await build(
          {
            root,
            output: unsigned === "" ? `${root}/dist/build` : `${unsigned}/push`,
            npm: values.npm,
            daemons: values.daemon.map((value) => {
              const [name = "", installable = ""] = value.split(/=(.*)/s);
              return { name, installable };
            }),
            images: values.ghcr.map((value) => {
              const [name = "", installable = ""] = value.split(/=(.*)/s);
              return { name, installable };
            }),
            signal,
          },
          execute,
        );
      },
      runner,
      env,
      signal,
    );
  }
}

if (import.meta.main)
  await runEntryPoint(async (signal) => main(process.argv.slice(2), signal));
