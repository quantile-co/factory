// One value in a repository's Python configuration that is worked out from
// its packages. The rules around it are written by hand; `factory python
// rules` writes only these values.

/**
 * The file a setting is in, at the repository's root. Ruff reads ruff.toml
 * and nothing else once that file exists, so its list goes there.
 */
export type SettingFile = "pyproject.toml" | "ruff.toml";

/** A list of names, or a table of tables such as Ruff's banned-api. */
export type SettingValue =
  | readonly string[]
  | Readonly<Record<string, Readonly<Record<string, string>>>>;

export interface Setting {
  readonly file: SettingFile;
  /** The table that holds the key, such as `["tool", "importlinter"]`. */
  readonly table: readonly string[];
  /**
   * For a list of tables, such as Import Linter's contracts: the `name` of
   * the one to change.
   */
  readonly named?: string;
  readonly key: string;
  readonly value: SettingValue;
}

/** How a message names a setting: `pyproject.toml tool.importlinter.root_packages`. */
export function settingName({ file, table, named, key }: Setting): string {
  const contract = named === undefined ? "" : `["${named}"]`;
  return `${file} ${table.join(".")}${contract}.${key}`;
}
