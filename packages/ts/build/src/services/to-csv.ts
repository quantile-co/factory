/** A cell with a comma, a quote or a line end goes in quotes, with its own quotes doubled. Any CSV reader undoes this. */
function quote(cell: string | number): string {
  const text = String(cell);
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/**
 * One table for CodeCharta's CSV importer: `path` first, then every column any row has.
 * An empty cell where a row does not have that number.
 */
export function toCsv(rows: readonly { readonly path: string }[]): string {
  const cells = rows.map(
    (row) => new Map<string, string | number>(Object.entries(row)),
  );
  const columns = [
    "path",
    ...new Set(
      cells
        .flatMap((row) => [...row.keys()])
        .filter((column) => column !== "path"),
    ),
  ];
  const lines = cells.map((row) =>
    columns.map((column) => quote(row.get(column) ?? "")).join(","),
  );
  return `${[columns.map(quote).join(","), ...lines].join("\n")}\n`;
}
