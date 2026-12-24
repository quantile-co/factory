// npm: stage each tarball for a maintainer to approve. npm accepts only the
// job's OIDC identity, through a trusted publisher that names the push
// environment and may only stage.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { Pushable, Registry } from "./types.ts";

// The first file in an npm tarball is package/package.json for pnpm pack,
// but search every entry: a tar header is 512 bytes with the name first and
// the octal size at byte 124.
function packedManifest(tarball: Buffer): { name: string; version: string } {
  const tar = gunzipSync(tarball);
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    const name = header.subarray(0, 100).toString().replace(/\0.*$/s, "");
    if (name === "") break;
    const size = Number.parseInt(
      header.subarray(124, 136).toString().replace(/\0.*$/s, "").trim() || "0",
      8,
    );
    const start = offset + 512;
    if (name === "package/package.json")
      // npm requires the packed manifest to have a name and a version.
      return JSON.parse(tar.subarray(start, start + size).toString()) as {
        name: string;
        version: string;
      };
    offset = start + Math.ceil(size / 512) * 512;
  }
  throw new Error("The tarball has no package/package.json");
}

export interface NpmOptions {
  /** The npm binary. */
  readonly npm: string;
  /** The packages this repository publishes; each push stages exactly one tarball of each. */
  readonly packages: readonly string[];
  readonly work: string;
  /** npm's environment, without stored tokens; the job's OIDC request stays. */
  readonly environment: Readonly<NodeJS.ProcessEnv>;
}

export function npm(options: NpmOptions): Registry {
  return {
    next: "A maintainer approves each staged version on npm.",
    push: async (files: readonly Pushable[]) => {
      const names = options.packages;
      if (files.length !== names.length)
        throw new Error(
          `Sign handed over ${files.length} npm tarballs for ${names.length} packages`,
        );
      // Check every tarball before staging any, so a bad one stages nothing.
      const checked = files.map(({ name, file }) => {
        const packed = packedManifest(readFileSync(file));
        const short = packed.name.split("/").at(-1) ?? "";
        if (
          !names.includes(packed.name) ||
          name !== `${short}-${packed.version}.tgz`
        )
          throw new Error(
            `${name} holds ${packed.name}@${packed.version}, not one of ${names.join(", ")}`,
          );
        return { file, packed };
      });
      if (
        new Set(checked.map(({ packed }) => packed.name)).size !== names.length
      )
        throw new Error("Sign handed over two tarballs of one package");
      // An empty user config leaves npm only the job's OIDC identity: no stored
      // token and no fallback. npm refuses unless the package trusts this
      // workflow, and a stage-only trust refuses anything but staging.
      const config = join(options.work, "npmrc");
      writeFileSync(config, "");
      const env: NodeJS.ProcessEnv = {
        ...options.environment,
        NPM_CONFIG_USERCONFIG: config,
      };
      for (const variable of ["GH_TOKEN", "NPM_TOKEN", "NODE_AUTH_TOKEN"])
        delete env[variable];
      for (const { file } of checked)
        execFileSync(
          options.npm,
          ["stage", "publish", "--ignore-scripts", file],
          {
            cwd: options.work,
            env,
            stdio: "inherit",
          },
        );
      return checked.map(({ packed }) => `${packed.name}@${packed.version}`);
    },
  };
}
