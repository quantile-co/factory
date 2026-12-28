// A remote Nix binary cache Sign pushes to: Cachix for public repositories,
// the Namespace Nix cache for private ones.
import type { NarInfo } from "../types/narinfo.ts";
import type { Signer } from "./signer.ts";

export interface BinaryCache {
  /** Whether pushing needs the cache signing key; Cachix signs with its own. */
  readonly signs: boolean;
  /** Push NARs from `directory` and their narinfos, signed with `signer` if given. */
  readonly push: (
    directory: string,
    infos: readonly NarInfo[],
    signer?: Signer,
  ) => Promise<void>;
}
