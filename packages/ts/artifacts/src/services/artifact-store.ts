// The artifact store: blobs one job leaves for a later job of the same run.
import type { Login } from "@quantile-co/factory-runner/types/login.ts";
import type { Area } from "../types/artifact-key.ts";

export interface ArtifactStore {
  /** Copy `key` in `area` to `file`; false if there is no such blob. */
  readonly download: (area: Area, key: string, file: string) => boolean;
  /** Store `file` at `key` in `area`, deleted after `expires`, such as 24h. */
  readonly upload: (
    area: Area,
    key: string,
    file: string,
    expires?: string,
  ) => void;
  /** The same store, acting with what `login` grants. */
  readonly as: (login: Login) => ArtifactStore;
}
