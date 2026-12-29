// CodeCharta's command-line tool, ccsh, and the map files it writes into
// the repository's .codecharta folder.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import type { Tool } from "@quantile-co/factory-runner/services/tool.ts";
import {
  type CodeChartaMap,
  describeColumns,
} from "../services/describe-columns.ts";
import { fileNameOf, listScenarios } from "../services/list-scenarios.ts";
import { toCsv } from "../services/to-csv.ts";

/** Where the map and everything it is built from goes, from the root. */
const folder = ".codecharta";
const map = `${folder}/map.cc.json.gz`;
const previous = `${folder}/previous.cc.json.gz`;

// Not our code, or not code: what is installed, built or generated, and what
// CodeCharta itself and the test runs write. .amp/in is Amp's own scratch
// folder. CodeCharta leaves out what .gitignore names by itself, and matches
// each pattern against a file's path from the root, which starts with a slash.
const generated = [
  "node_modules",
  "\\.next",
  "dist",
  "\\.venv",
  "\\.codecharta",
  "/drizzle/",
  "^/out/",
  "^/\\.amp/in/",
];
const lockFiles = ["pnpm-lock\\.yaml", "uv\\.lock"];

export class CodeCharta {
  readonly #tool: Tool;
  readonly #root: string;
  /** The maps to merge into one, in order. */
  readonly #parts: string[] = [];

  /** Runs ccsh with `tool` in the repository at `root`. */
  constructor(tool: Tool, root: string) {
    this.#tool = tool;
    this.#root = root;
    mkdirSync(join(root, folder), { recursive: true });
  }

  /**
   * Keeps the last map as previous.cc.json.gz. Load both in CodeCharta's
   * viewer and pick Compare to see what changed.
   */
  keepPrevious(): void {
    if (existsSync(join(this.#root, map)))
      renameSync(join(this.#root, map), join(this.#root, previous));
  }

  #part(name: string): string {
    const part = `${folder}/${name}.cc.json.gz`;
    this.#parts.push(part);
    return part;
  }

  /** Every parser that applies, and the git history. */
  analyse(): void {
    this.#tool.run("ccsh", [
      "analyse",
      ".",
      "-q",
      "--without=domainlanguageparser",
      "-e",
      [...generated, ...lockFiles].join(","),
      "-o",
      this.#part("code"),
    ]);
  }

  /** The words of the domain, from names and strings and not from comments. */
  words(): void {
    this.#tool.run("ccsh", [
      "domainlanguageparser",
      ".",
      "--comment-weight=0",
      "-e",
      generated.join(","),
      "-o",
      this.#part("words"),
    ]);
  }

  /**
   * Adds one table of our own numbers: one row for each file, and `path`
   * from the root. A table without rows adds nothing.
   */
  add(name: string, rows: readonly { readonly path: string }[]): void {
    const csv = `${folder}/${name}.csv`;
    writeFileSync(join(this.#root, csv), toCsv(rows));
    if (rows.length === 0) return;
    this.#tool.run("ccsh", [
      "csvimport",
      csv,
      "--path-column-name=path",
      "-d",
      ",",
      "-o",
      this.#part(name),
    ]);
  }

  /** A table that is not about files, to read as it is. */
  write(name: string, text: string): void {
    writeFileSync(join(this.#root, folder, name), text);
  }

  /**
   * Merges the parts into the map, tells it what each of our columns means,
   * and writes the saved views beside it. Returns the map's path.
   */
  finish(): string {
    this.#tool.run("ccsh", ["merge", ...this.#parts, "-o", map]);
    const file = join(this.#root, map);
    // ccsh writes its own format, of which describeColumns names its part.
    const merged = JSON.parse(
      gunzipSync(readFileSync(file)).toString("utf8"),
    ) as CodeChartaMap;
    writeFileSync(file, gzipSync(JSON.stringify(describeColumns(merged))));
    const scenarios = join(this.#root, folder, "scenarios");
    mkdirSync(scenarios, { recursive: true });
    for (const scenario of listScenarios())
      writeFileSync(
        join(scenarios, fileNameOf(scenario)),
        `${JSON.stringify(scenario, null, 2)}\n`,
      );
    return map;
  }
}
