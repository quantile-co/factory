// A Packager for tests: it records what it was asked, names each tarball
// after its directory, and fails a step on request.
import type { Packager } from "../../services/packager.ts";

export class FakePackager implements Packager {
  /** Each step, in order: `clear <dir>`, `pack <dir> <into>`, `image <installable> <file>`, `unchanged`. */
  readonly calls: string[] = [];
  /** The step that fails: `pack`, `image` or `unchanged`. */
  failing: "pack" | "image" | "unchanged" | undefined;

  clear(directory: string): void {
    this.calls.push(`clear ${directory}`);
  }

  async pack(directory: string, into: string): Promise<string> {
    this.#step("pack", `${directory} ${into}`);
    return `${directory.split("/").at(-1) ?? ""}-1.2.3.tgz`;
  }

  async image(installable: string, file: string): Promise<string> {
    this.#step("image", `${installable} ${file}`);
    return `/nix/store/${installable.replaceAll(/\W/gu, "-")}.tar.gz`;
  }

  async unchanged(): Promise<void> {
    this.#step("unchanged", "");
  }

  #step(name: "pack" | "image" | "unchanged", detail: string): void {
    this.calls.push(`${name} ${detail}`.trim());
    if (this.failing === name) throw new Error(`${name} failed`);
  }
}
