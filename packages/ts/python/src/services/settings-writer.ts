// The files the Python rule lists are written into.
import type { Setting } from "../types/setting.ts";

export interface SettingsWriter {
  /** The settings whose value in its file differs from the one given. */
  readonly outdated: (settings: readonly Setting[]) => Setting[];
  /** Write each setting into its file and leave everything else as it is. */
  readonly write: (settings: readonly Setting[]) => void;
}
