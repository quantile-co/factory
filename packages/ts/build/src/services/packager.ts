// What Build's job needs to turn a checkout into files a Push job pushes.

export interface Packager {
  /** Remove `directory` and all it holds, so nothing stale is pushed. */
  readonly clear: (directory: string) => void;
  /**
   * Pack the npm package in `directory`, relative to the repository root,
   * into the directory `into`; returns the tarball's file name.
   */
  readonly pack: (
    directory: string,
    into: string,
    signal?: AbortSignal,
  ) => Promise<string>;
  /**
   * Build `installable`'s image archive and copy it to `file`; returns
   * where Nix built it.
   */
  readonly image: (
    installable: string,
    file: string,
    signal?: AbortSignal,
  ) => Promise<string>;
  /** Fail unless the checkout is as committed. */
  readonly unchanged: (signal?: AbortSignal) => Promise<void>;
}
