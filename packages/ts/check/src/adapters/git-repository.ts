// The Repository of a Git checkout, read with the git command and the file
// system.
import { execFileSync, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
} from "node:fs";
import { join } from "node:path";
import type { Repository } from "../services/repository.ts";

const maxBuffer = 256 * 1024 * 1024;

export class GitRepository implements Repository {
  readonly root: string;

  /** The repository that holds `cwd`, by default the working directory. */
  constructor(cwd?: string) {
    this.root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd,
      encoding: "utf8",
    }).trim();
  }

  #git(args: readonly string[]): string {
    return execFileSync("git", args, {
      cwd: this.root,
      encoding: "utf8",
      maxBuffer,
    });
  }

  files(pathspecs: readonly string[], untracked: boolean): string[] {
    const listed = this.#git([
      "ls-files",
      "--cached",
      ...(untracked ? ["--others", "--exclude-standard"] : []),
      "-z",
      "--",
      ...pathspecs,
    ]);
    return [...new Set(listed.split("\0"))].filter((file) => {
      if (file === "") return false;
      try {
        return lstatSync(join(this.root, file)).isFile();
      } catch {
        return false;
      }
    });
  }

  tracked(): string[] {
    return this.#git(["ls-files", "--cached", "-z"])
      .split("\0")
      .filter((file) => file !== "");
  }

  executables(): string[] {
    return this.#git(["ls-files", "--stage", "-z"])
      .split("\0")
      .flatMap((entry) => {
        const file = entry.split("\t")[1];
        return entry.startsWith("100755") && file !== undefined ? [file] : [];
      });
  }

  lfs(files: readonly string[]): ReadonlySet<string> {
    if (files.length === 0) return new Set();
    // Each file is three fields: its path, the attribute and its value.
    const fields = this.#git([
      "check-attr",
      "-z",
      "filter",
      "--",
      ...files,
    ]).split("\0");
    return new Set(
      fields.flatMap((field, index) => {
        const file = fields[index - 2];
        return index % 3 === 2 && field === "lfs" && file !== undefined
          ? [file]
          : [];
      }),
    );
  }

  isTracked(path: string): boolean {
    const listed = spawnSync(
      "git",
      ["ls-files", "--error-unmatch", "--", `:(literal)${path}`],
      { cwd: this.root, stdio: "ignore" },
    );
    return listed.status === 0;
  }

  unpushed(): string[] {
    const born = spawnSync(
      "git",
      ["rev-parse", "--verify", "--quiet", "HEAD"],
      {
        cwd: this.root,
        stdio: "ignore",
      },
    );
    if (born.status !== 0) return [];
    return this.#git(["rev-list", "HEAD", "--not", "--remotes"])
      .split("\n")
      .filter((commit) => commit !== "")
      .map((commit) => this.#git(["log", "-1", "--format=%B", commit]));
  }

  shallow(): boolean {
    return (
      this.#git(["rev-parse", "--is-shallow-repository"]).trim() !== "false"
    );
  }

  exists(path: string): boolean {
    return existsSync(join(this.root, path));
  }

  isBrokenSymlink(path: string): boolean {
    try {
      return (
        lstatSync(join(this.root, path)).isSymbolicLink() && !this.exists(path)
      );
    } catch {
      return false;
    }
  }

  size(path: string): number {
    return lstatSync(join(this.root, path)).size;
  }

  read(path: string): string | undefined {
    try {
      return readFileSync(join(this.root, path), "utf8");
    } catch {
      return undefined;
    }
  }

  head(path: string, length: number): string {
    const buffer = Buffer.alloc(length);
    const descriptor = openSync(join(this.root, path), "r");
    try {
      return buffer
        .subarray(0, readSync(descriptor, buffer, 0, length, 0))
        .toString("latin1");
    } finally {
      closeSync(descriptor);
    }
  }
}
