// npm: stage each tarball for a maintainer to approve. npm accepts only the
// job's OIDC identity, through a trusted publisher that names the push
// environment and may only stage.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import type { Registry } from "../services/registry.ts";
import { type Checked, tarballName } from "../types/pushable.ts";

interface PackedManifest {
  readonly name: string;
  readonly version: string;
}

// The first file in an npm tarball is package/package.json for pnpm pack,
// but search every entry: a tar header is 512 bytes with the name first and
// the octal size at byte 124.
function packedManifest(tarball: Readonly<Buffer>): PackedManifest {
  const tar = gunzipSync(tarball);
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    const name = header.subarray(0, 100).toString().replace(/\0.*$/su, "");
    if (name === "") break;
    const size = Number.parseInt(
      header.subarray(124, 136).toString().replace(/\0.*$/su, "").trim() || "0",
      8,
    );
    const start = offset + 512;
    if (name === "package/package.json")
      // npm requires the packed manifest to have a name and a version.
      return JSON.parse(
        tar.subarray(start, start + size).toString(),
      ) as PackedManifest;
    offset = start + Math.ceil(size / 512) * 512;
  }
  throw new AppError("invalid", "The tarball has no package/package.json");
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

export class NpmRegistry implements Registry {
  readonly next = "A maintainer approves each staged version on npm.";
  readonly #options: NpmOptions;

  constructor(options: NpmOptions) {
    this.#options = options;
  }

  async push(files: readonly Checked[]): Promise<string[]> {
    const { packages: names, work } = this.#options;
    if (files.length !== names.length)
      throw new AppError(
        "invalid",
        `Sign passed ${files.length} npm tarballs for ${names.length} packages`,
      );
    // Check every tarball before staging any, so a bad one stages nothing.
    const checked = files.map(({ name, file }) => {
      const packed = packedManifest(readFileSync(file));
      if (
        !names.includes(packed.name) ||
        name !== tarballName(packed.name, packed.version)
      )
        throw new AppError(
          "invalid",
          `${name} holds ${packed.name}@${packed.version}, not one of ${names.join(", ")}`,
        );
      return { file, packed };
    });
    if (new Set(checked.map(({ packed }) => packed.name)).size !== names.length)
      throw new AppError("invalid", "Sign passed two tarballs of one package");
    // An empty user config leaves npm only the job's OIDC identity: no stored
    // token and no fallback. npm refuses unless the package trusts this
    // workflow, and a stage-only trust refuses anything but staging.
    const config = join(work, "npmrc");
    writeFileSync(config, "");
    const {
      GH_TOKEN: _github,
      NPM_TOKEN: _npm,
      NODE_AUTH_TOKEN: _node,
      ...environment
    } = this.#options.environment;
    for (const { file } of checked)
      execFileSync(
        this.#options.npm,
        ["stage", "publish", "--ignore-scripts", file],
        {
          cwd: work,
          env: { ...environment, NPM_CONFIG_USERCONFIG: config },
          stdio: "inherit",
        },
      );
    return checked.map(({ packed }) => `${packed.name}@${packed.version}`);
  }
}
