// The Amp orb the Namespace cache reader runs in: its service supervisor,
// its workload identity and the proxy process the reader serves with.

export interface Orb {
  /** Start the orb service `name`, which runs `command` and listens on `port`, then restart it. */
  readonly restartService: (
    name: string,
    port: number,
    command: string,
  ) => void;
  /** The user's nix.conf, or "" if there is none. */
  readonly readNixConfig: () => string;
  readonly writeNixConfig: (text: string) => void;
  /**
   * Exchange the orb's workload identity for a read-only Namespace token,
   * kept in `keychain`; throws when the exchange is refused.
   */
  readonly login: (keychain: string) => void;
  /**
   * Point Turbo's global config at the Namespace Turbo cache with a token
   * from `keychain`; false if Namespace issued none.
   */
  readonly configureTurbo: (keychain: string) => boolean;
  /**
   * Serve the Nix cache with `keychain`'s token until the proxy exits or
   * `lifetime` milliseconds pass; its exit status, or undefined at the end
   * of its lifetime.
   */
  readonly proxy: (
    keychain: string,
    lifetime: number,
  ) => Promise<number | undefined>;
  readonly wait: (milliseconds: number) => Promise<void>;
  readonly warn: (message: string) => void;
}
