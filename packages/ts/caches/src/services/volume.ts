// The files a service reads from the runner's disk, such as the directory
// main's job left for Sign.

export interface Volume {
  /** A directory's entries, sorted; none for a missing directory. */
  readonly list: (directory: string) => string[];
  /** A file's text, or undefined if there is no such file. */
  readonly read: (path: string) => string | undefined;
}
