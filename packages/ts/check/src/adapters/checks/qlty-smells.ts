// Qlty smells: no function or file is too complex, takes too many
// parameters or nests too deep, and no code is written twice.
// .qlty/qlty.toml sets the limits and the files Qlty skips. Qlty exits 0
// when it finds smells, so the check counts the results of its SARIF report.
import { CommandFailure } from "@quantile-co/factory-runner/types/command-failure.ts";
import type { RepositoryCheck } from "../../services/run.ts";

/** Qlty reports nothing home; its upgrade check and cloud config are flags. */
const qltyEnvironment: NodeJS.ProcessEnv = { QLTY_TELEMETRY: "off" };

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null;

/** The value at `path` in parsed JSON, or undefined where a step is missing. */
function at(value: unknown, path: readonly (string | number)[]): unknown {
  let current = value;
  for (const key of path) {
    if (!isRecord(current)) return undefined;
    current = current[key];
  }
  return current;
}

/** One smell as `file:line: message`. */
function line(result: unknown): string {
  const place = at(result, ["locations", 0, "physicalLocation"]);
  const file = at(place, ["artifactLocation", "uri"]);
  const start = at(place, ["region", "startLine"]);
  const message = at(result, ["message", "text"]);
  return `${String(file)}:${String(start)}: ${String(message)}`;
}

/** Each smell in Qlty's SARIF report; a report with no result list throws. */
function smells(report: string): readonly string[] {
  const results = at(JSON.parse(report), ["runs", 0, "results"]);
  if (!Array.isArray(results))
    throw new CommandFailure(1, "Qlty's report lists no results");
  const entries: readonly unknown[] = results;
  return entries.map(line);
}

export const qltySmells: RepositoryCheck = {
  name: "qlty-smells",
  run: ({ tool, log }) => {
    const { status, stdout } = tool.capture(
      "qlty",
      [
        "smells",
        "--all",
        "--sarif",
        "--quiet",
        "--no-upgrade-check",
        "--no-cloud-config",
      ],
      { env: qltyEnvironment },
    );
    if (status !== 0) throw new CommandFailure(status, "qlty failed");
    const found = smells(stdout);
    for (const smell of found) log(smell);
    if (found.length > 0)
      throw new CommandFailure(1, `Qlty found ${found.length} smells`);
  },
};
