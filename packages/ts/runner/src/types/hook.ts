/**
 * Something a job's script needs around it, such as a cache proxy: setup
 * returns what to add to the script's environment and how to tear it down.
 */
export interface Hook {
  readonly setup: (
    env: Readonly<NodeJS.ProcessEnv>,
    signal?: AbortSignal,
  ) => Promise<{
    readonly env?: NodeJS.ProcessEnv;
    readonly teardown?: () => Promise<void>;
  }>;
}
