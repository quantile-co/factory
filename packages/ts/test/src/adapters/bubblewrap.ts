// A Tool that runs every command inside a Bubblewrap sandbox: the whole disk
// is read-only but the repository's out folder, /tmp and the home directory
// are fresh and empty, and there is no network but the sandbox's own
// loopback. A mutation run changes code that deletes and writes real files;
// in here a change that picks the wrong place fails, where outside it would
// change the machine. Bubblewrap exists on Linux only.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type {
  Captured,
  Tool,
  ToolOptions,
} from "@quantile-co/factory-runner/services/tool.ts";

/** The folder under the root that tests and their reports may write. */
const writable = "out";
// Vitest writes its bundled config next to the installed packages.
const scratch = "node_modules/.vite-temp";

export class Bubblewrap implements Tool {
  readonly #tool: Tool;
  readonly #root: string;

  /** Commands run through `tool`, in the repository at `root`. */
  constructor(tool: Tool, root: string) {
    this.#tool = tool;
    this.#root = root;
  }

  // The mount points must exist before the disk turns read-only.
  #wrap(
    command: string,
    args: readonly string[],
    { cwd = this.#root }: ToolOptions,
  ): string[] {
    for (const folder of [writable, scratch])
      mkdirSync(join(this.#root, folder), { recursive: true });
    const out = join(this.#root, writable);
    return [
      ["--ro-bind", "/", "/"],
      ["--dev", "/dev"],
      ["--proc", "/proc"],
      ["--tmpfs", "/tmp"],
      ["--tmpfs", "/run"],
      // Again, for a repository that is itself under /tmp.
      ["--ro-bind", this.#root, this.#root],
      ["--bind", out, out],
      ["--tmpfs", join(this.#root, scratch)],
      ["--dir", "/tmp/home", "--setenv", "HOME", "/tmp/home"],
      ["--dir", "/tmp/run", "--setenv", "XDG_RUNTIME_DIR", "/tmp/run"],
      ["--setenv", "TMPDIR", "/tmp"],
      ["--unsetenv", "XDG_CONFIG_HOME"],
      ["--unsetenv", "XDG_CACHE_HOME"],
      ["--unsetenv", "XDG_STATE_HOME"],
      ["--unshare-net", "--unshare-pid", "--unshare-ipc", "--die-with-parent"],
      ["--chdir", cwd],
      ["--", command, ...args],
    ].flat();
  }

  run(
    command: string,
    args: readonly string[],
    options: ToolOptions = {},
  ): void {
    this.#tool.run("bwrap", this.#wrap(command, args, options), options);
  }

  read(
    command: string,
    args: readonly string[],
    options: ToolOptions = {},
  ): string {
    return this.#tool.read(
      "bwrap",
      this.#wrap(command, args, options),
      options,
    );
  }

  capture(
    command: string,
    args: readonly string[],
    options: ToolOptions = {},
  ): Captured {
    return this.#tool.capture(
      "bwrap",
      this.#wrap(command, args, options),
      options,
    );
  }
}
