// The signed cache manifest: the pnpm index rows and Turbo entries main
// vouches for, one section per workflow. Any branch can write the
// repository's cache volume, so every job that mounts it first keeps only
// what the manifest names or what matches its own content hash. On main, the
// job that runs repository code reports what it used, and Sign signs that
// report into the manifest. The envelope keeps the field name `list`, which
// manifests already signed use.

export type Entries = Record<string, string>;

/** What one workflow's job that runs repository code used on main. */
interface Section {
  /** Turbo task hash → SHA-256 of its `.tar.zst`. */
  readonly turbo: Readonly<Entries>;
}

/** What that job reports to its Sign job. */
export interface Report extends Section {
  /** pnpm index row key → SHA-256 of the row's canonical form. */
  readonly pnpm: Readonly<Entries>;
}

export interface Manifest {
  readonly pnpm: Readonly<Entries>;
  /** One section per workflow, by name; each Sign replaces only its own. */
  readonly sections: Readonly<Record<string, Section>>;
}

/** The manifest as stored: its JSON text and Sign's signature over it. */
export interface Envelope {
  readonly repository: string;
  readonly list: string;
  readonly signature: string;
}

const hex64 = /^[0-9a-f]{64}$/;
export const turboHash = /^[0-9a-f]{16}$|^[0-9a-f]{64}$/;
export const pnpmKey = /^sha\d+-[A-Za-z0-9+/]+=*\t[^\t\n]+$/;

/** What Sign signs for a manifest: the repository and its list's SHA-256. */
export function manifestMessage(repository: string, digest: string): string {
  return `quantile_factory_cache_1;${repository};sha256:${digest}`;
}

/**
 * What Sign signs for a Turbo artifact: the team, the artifact's hash and
 * its body's SHA-256, so an altered artifact or one replayed under another
 * hash does not verify.
 */
export function turboMessage(
  team: string,
  hash: string,
  digest: string,
): string {
  return `quantile_factory_turbo_1;${team};${hash};sha256:${digest}`;
}

function record(
  value: unknown,
  keys: Readonly<RegExp>,
  values: Readonly<RegExp>,
): Entries {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("Expected an object");
  const result: Entries = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!keys.test(key) || typeof entry !== "string" || !values.test(entry))
      throw new Error(`Invalid cache manifest entry ${key}`);
    result[key] = entry;
  }
  return result;
}

function section(value: unknown): Section {
  // Each field is checked by record().
  const { turbo } = (value ?? {}) as { turbo?: unknown };
  return { turbo: record(turbo ?? {}, turboHash, hex64) };
}

export function parseReport(text: string): Report {
  // Each field is checked by record() and section().
  const value = JSON.parse(text) as { pnpm?: unknown };
  return { pnpm: record(value.pnpm ?? {}, pnpmKey, hex64), ...section(value) };
}

export function parseManifest(text: string): Manifest {
  // Each field is checked below.
  const value = JSON.parse(text) as { pnpm?: unknown; sections?: unknown };
  if (typeof value.sections !== "object" || value.sections === null)
    throw new Error("Expected sections");
  const sections: Record<string, Section> = {};
  for (const [name, entry] of Object.entries(value.sections))
    sections[name] = section(entry);
  return { pnpm: record(value.pnpm ?? {}, pnpmKey, hex64), sections };
}
