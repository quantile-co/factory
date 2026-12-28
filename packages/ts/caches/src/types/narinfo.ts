// A narinfo: what a Nix binary cache says about one store path. Sign reads
// them from the unsigned file's Nix binary cache, signs them and pushes them.

export interface NarInfo {
  /** Its file name in the cache, `<store hash>.narinfo`. */
  readonly file: string;
  readonly fields: ReadonlyMap<string, string>;
  readonly text: string;
}

export function parseNarinfo(file: string, text: string): NarInfo {
  const fields = new Map<string, string>();
  for (const line of text.split("\n")) {
    const separator = line.indexOf(": ");
    if (separator > 0)
      fields.set(line.slice(0, separator), line.slice(separator + 2));
  }
  return { file, fields, text };
}

export function field(info: NarInfo, name: string): string {
  const value = info.fields.get(name);
  if (value === undefined) throw new Error(`${info.file} has no ${name}`);
  return value;
}

export function references(info: NarInfo): string[] {
  return (info.fields.get("References") ?? "").split(" ").filter(Boolean);
}

/** The 32-character hash that starts the store path's name. */
export function storeHash(info: NarInfo): string {
  return field(info, "StorePath").slice("/nix/store/".length, 43);
}

/** `infos` with each one's references before it, as a cache must receive them. */
export function referencesFirst(infos: readonly NarInfo[]): NarInfo[] {
  const byPath = new Map(
    infos.map((info) => [info.fields.get("StorePath"), info]),
  );
  const ordered: NarInfo[] = [];
  const seen = new Set<NarInfo>();
  const visit = (info: NarInfo): void => {
    if (seen.has(info)) return;
    seen.add(info);
    for (const reference of references(info)) {
      const dependency = byPath.get(`/nix/store/${reference}`);
      if (dependency !== undefined) visit(dependency);
    }
    ordered.push(info);
  };
  for (const info of infos) visit(info);
  return ordered;
}

/** Nix verifies this fingerprint against the narinfo's signature. */
export function fingerprint(info: NarInfo): string {
  return [
    "1",
    field(info, "StorePath"),
    field(info, "NarHash"),
    field(info, "NarSize"),
    references(info)
      .map((reference) => `/nix/store/${reference}`)
      .join(","),
  ].join(";");
}
