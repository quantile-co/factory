// A BinaryCache for tests: it records each push.
import type { BinaryCache } from "../../services/binary-cache.ts";
import type { Signer } from "../../services/signer.ts";
import type { NarInfo } from "../../types/narinfo.ts";

export class FakeBinaryCache implements BinaryCache {
  readonly signs: boolean;
  /** Each push: the directory, the narinfo files and whether a signer came. */
  readonly pushes: {
    directory: string;
    files: string[];
    signed: boolean;
  }[] = [];

  constructor(signs = true) {
    this.signs = signs;
  }

  async push(
    directory: string,
    infos: readonly NarInfo[],
    signer?: Signer,
  ): Promise<void> {
    this.pushes.push({
      directory,
      files: infos.map((info) => info.file),
      signed: signer !== undefined,
    });
  }
}
