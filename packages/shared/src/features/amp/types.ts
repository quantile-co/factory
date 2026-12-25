// The Amp orb Namespace cache reader: an orb service that exchanges Amp
// workload identity for a read-only Namespace token, serves the Nix cache on
// loopback and keeps Turbo's global config pointed at the Namespace cache.

/** The cache the reader reads and where it keeps its state. */
export interface NixcacheOptions {
  /** Namespace tenant ID of the cache workspace; empty disables the reader. */
  readonly tenant: string;
  /** Public signing key of the cache; empty disables the reader, since Nix rejects every path without it. */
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
