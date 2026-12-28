// An Orb for tests: it records what the reader did and answers with the
// results the test gave it.
import type { Orb } from "../../services/orb.ts";

export interface FakeOrbOptions {
  readonly nixConfig?: string;
  /** Whether the token exchange is refused. */
  readonly refuseLogin?: boolean;
  /** Whether Namespace issues a Turbo token. */
  readonly turbo?: boolean;
  /** What each run of the proxy ends with; undefined is the end of its lifetime. */
  readonly statuses?: readonly (number | undefined)[];
}

export class FakeOrb implements Orb {
  /** What the reader did, in order. */
  readonly calls: string[] = [];
  readonly warnings: string[] = [];
  nixConfig: string;
  readonly #options: FakeOrbOptions;
  #runs = 0;

  constructor(options: FakeOrbOptions = {}) {
    this.#options = options;
    this.nixConfig = options.nixConfig ?? "";
  }

  restartService(name: string, port: number, command: string): void {
    this.calls.push(`restart ${name} on ${port}: ${command}`);
  }

  readNixConfig(): string {
    return this.nixConfig;
  }

  writeNixConfig(text: string): void {
    this.nixConfig = text;
  }

  login(keychain: string): void {
    this.calls.push(`login ${keychain}`);
    if (this.#options.refuseLogin === true) throw new Error("refused");
  }

  configureTurbo(keychain: string): boolean {
    this.calls.push(`turbo ${keychain}`);
    return this.#options.turbo ?? true;
  }

  async proxy(keychain: string, lifetime: number): Promise<number | undefined> {
    this.calls.push(`proxy ${keychain} for ${lifetime / 3_600_000}h`);
    return (this.#options.statuses ?? [0])[this.#runs++];
  }

  async wait(milliseconds: number): Promise<void> {
    this.calls.push(`wait ${milliseconds}`);
  }

  warn(message: string): void {
    this.warnings.push(message);
  }
}
