// The remote Turbo cache. Any branch can write it, so readers accept only
// artifacts Sign signed, and only Sign pushes.
import type { Signer } from "./signer.ts";

/** Where the remote cache is and a token for it. */
export interface TurboAccess {
  readonly api: string;
  readonly team: string;
  readonly token: string;
}

export interface TurboRemote {
  /** A token for the remote cache, valid for `duration`, such as `2h`. */
  readonly access: (duration: string) => TurboAccess;
  /** Sign and upload each Turbo artifact in `directory`; returns the count. */
  readonly push: (directory: string, signer: Signer) => Promise<number>;
}
