import * as hegel from "@hegeldev/hegel";
import * as gs from "@hegeldev/hegel/generators";
import { expect, it } from "vitest";
import { toCsv } from "./to-csv.ts";

it("writes one table, with an empty cell where a row has no number", () => {
  const typescript = { path: "a.ts", imports: 2, type_only: 1 };
  const python = { path: "b.py", imports: 3 };
  const csv = toCsv([typescript, python]);
  expect(csv).toBe("path,imports,type_only\na.ts,2,1\nb.py,3,\n");
});

it("writes the table the map reads", async () => {
  const rows = [
    {
      path: "packages/ts/traces/src/services/process-events.ts",
      imports: 4,
      type_only: 3,
      dependents: 2,
    },
    {
      path: "packages/ts/traces/src/jobs/ingest-job.ts",
      imports: 7,
      dependents: 1,
      instability: 0.88,
    },
    {
      path: "packages/py/anomalies/src/factory_anomalies/services/detect_anomalies.py",
      imports: 2,
    },
  ];
  await expect(toCsv(rows)).toMatchFileSnapshot("./__snapshots__/to-csv.csv");
});

/** Reads a CSV file the way any reader does: a cell in quotes may hold commas, line ends and doubled quotes. */
function readCsv(csv: string): string[][] {
  const cell = /(?:"((?:[^"]|"")*)"|([^",\n]*))(,|\n)/gy;
  const lines: string[][] = [[]];
  for (const [, quoted, plain, end] of csv.matchAll(cell)) {
    lines
      .at(-1)
      ?.push(
        quoted === undefined ? (plain ?? "") : quoted.replaceAll('""', '"'),
      );
    if (end === "\n") lines.push([]);
  }
  return lines.slice(0, -1);
}

it("writes any path so that it reads back as the same path", () =>
  hegel.test((tc) => {
    const paths = tc.draw(
      gs.arrays(gs.text({ minSize: 1 }), { maxSize: 5 }),
      "paths",
    );
    const [header, ...lines] = readCsv(
      toCsv(paths.map((path, index) => ({ path, imports: index }))),
    );
    expect(header).toEqual(paths.length > 0 ? ["path", "imports"] : ["path"]);
    expect(lines).toEqual(paths.map((path, index) => [path, String(index)]));
  }));
