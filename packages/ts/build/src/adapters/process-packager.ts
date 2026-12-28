// The Packager on the job's own tools: pnpm packs, Nix builds each image
// archive, and git says whether the checkout is still as committed.
import { copyFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import type { Execute } from "@quantile-co/factory-runner/types/execution.ts";
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import type { Packager } from "../services/packager.ts";
import { tarballName } from "../types/pushable.ts";

export class ProcessPackager implements Packager {
  readonly #root: string;
  readonly #execute: Execute;

  /** `root` is the repository's checkout; `execute` runs the job's commands. */
  constructor(root: string, execute: Execute) {
    this.#root = root;
    this.#execute = execute;
  }

  clear(directory: string): void {
    rmSync(directory, { recursive: true, force: true });
  }

  async pack(
    directory: string,
    into: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const cwd = join(this.#root, directory);
    // A package manifest has a name and a version.
    const { name, version } = JSON.parse(
      readFileSync(join(cwd, "package.json"), "utf8"),
    ) as { name: string; version: string };
    const file = tarballName(name, version);
    mkdirSync(into, { recursive: true });
    await this.#execute("pnpm", ["pack", "--out", join(into, file)], {
      signal,
      inheritStderr: true,
      cwd,
    });
    return file;
  }

  async image(
    installable: string,
    file: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const archive = await this.#execute(
      "nix",
      ["build", installable, "--no-link", "--print-out-paths"],
      { signal, inheritStderr: true, cwd: this.#root },
    );
    if (!isAbsolute(archive) || /\s/u.test(archive))
      throw new AppError("failed", "Expected one Nix image output");
    mkdirSync(dirname(file), { recursive: true });
    copyFileSync(archive, file);
    return archive;
  }

  async unchanged(signal?: AbortSignal): Promise<void> {
    await this.#execute("git", ["diff", "--exit-code", "HEAD"], {
      signal,
      inheritStderr: true,
      cwd: this.#root,
    });
  }
}
