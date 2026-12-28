// A SettingsWriter on the TOML files at a repository's root. It changes
// only the values it is given: comments, order and layout stay as written.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse, patch } from "@decimalturn/toml-patch";
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import type { SettingsWriter } from "../services/settings-writer.ts";
import {
  type Setting,
  type SettingFile,
  settingName,
} from "../types/setting.ts";

type Table = Record<string, unknown>;

const isTable = (value: unknown): value is Table =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// A new table of tables, such as Ruff's banned-api, gets its own header
// and one row per entry.
const format = { inlineTableStart: 3 };

// `value` as text that is the same for two tables whose keys differ only
// in order.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isTable(value))
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

/**
 * The table of `document` that holds a setting's key. A table on the way
 * that is missing is made; a contract is written by hand, so one that is
 * missing is an error.
 */
// oxlint-disable-next-line typescript/prefer-readonly-parameter-types -- makes the missing tables in the document
function tableOf(document: Table, setting: Setting): Table {
  let table: unknown = document;
  for (const name of setting.table) {
    if (!isTable(table)) break;
    table[name] ??= {};
    table = table[name];
  }
  if (setting.named === undefined) {
    if (isTable(table)) return table;
  } else if (Array.isArray(table)) {
    const contract: unknown = table.find(
      (item: unknown) => isTable(item) && item.name === setting.named,
    );
    if (isTable(contract)) return contract;
  }
  const what =
    setting.named === undefined
      ? `no table ${setting.table.join(".")}`
      : `no ${setting.table.join(".")} entry named "${setting.named}"`;
  throw new AppError(
    "invalid",
    `${setting.file} has ${what}, which ${settingName(setting)} belongs in`,
  );
}

export class TomlSettingsWriter implements SettingsWriter {
  readonly #root: string;

  constructor(root: string) {
    this.#root = root;
  }

  outdated(settings: readonly Setting[]): Setting[] {
    const documents = new Map<SettingFile, Table>();
    return settings.filter((setting) => {
      const document =
        documents.get(setting.file) ?? this.#read(setting.file).document;
      documents.set(setting.file, document);
      // A table that is not written holds nothing, as an empty one does.
      const empty = Array.isArray(setting.value) ? undefined : {};
      return (
        canonical(tableOf(document, setting)[setting.key] ?? empty) !==
        canonical(setting.value)
      );
    });
  }

  write(settings: readonly Setting[]): void {
    for (const file of new Set(settings.map((setting) => setting.file))) {
      const { text, document } = this.#read(file);
      for (const setting of settings)
        if (setting.file === file)
          tableOf(document, setting)[setting.key] = setting.value;
      writeFileSync(join(this.#root, file), patch(text, document, format));
    }
  }

  #read(file: SettingFile): { text: string; document: Table } {
    let text: string;
    let document: unknown;
    try {
      text = readFileSync(join(this.#root, file), "utf8");
      document = parse(text);
    } catch (error) {
      throw new AppError(
        "invalid",
        `Cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    if (!isTable(document))
      throw new AppError("invalid", `${file} is not a TOML table`);
    return { text, document };
  }
}
