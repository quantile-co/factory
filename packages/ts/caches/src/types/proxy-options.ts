// What the Amp orb's Namespace cache reader is configured with: an orb
// service that exchanges Amp workload identity for a read-only Namespace
// token, serves the Nix cache on loopback and keeps Turbo's global config
// pointed at the Namespace cache.

/** The cache the reader reads and where it keeps its state. */
export interface NixcacheOptions {
  /** Namespace tenant ID of the cache workspace. */
  readonly tenant: string;
  /** Public signing key of the cache. */
  readonly publicKey: string;
  /** Loopback port of the Nix cache proxy. */
  readonly port: number;
  /** Audience of the Amp workload-identity token the trust relationship accepts. */
  readonly audience: string;
  /** `$XDG_CONFIG_HOME`, or `~/.config`. */
  readonly configHome: string;
  /** `$XDG_CACHE_HOME`, or `~/.cache`. */
  readonly cacheHome: string;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null;

const isName = (value: unknown): value is string =>
  typeof value === "string" && value !== "";

/** The reader's config Nix wrote at `source`, merged with the user's directories. */
export function parseNixcacheOptions(
  text: string,
  source: string,
  directories: Pick<NixcacheOptions, "configHome" | "cacheHome">,
): NixcacheOptions {
  const config: unknown = JSON.parse(text);
  const record: Readonly<Record<string, unknown>> = isRecord(config)
    ? config
    : {};
  const { tenant, publicKey, port, audience } = record;
  if (
    !isName(tenant) ||
    !isName(publicKey) ||
    typeof port !== "number" ||
    typeof audience !== "string"
  )
    throw new Error(
      `${source} needs a tenant, publicKey, port and audience for the Namespace cache reader`,
    );
  return { tenant, publicKey, port, audience, ...directories };
}
