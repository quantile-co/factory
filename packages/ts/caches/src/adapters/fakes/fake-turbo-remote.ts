// A TurboRemote for tests: it issues a fixed token and records each push.
import type { Signer } from "../../services/signer.ts";
import type { TurboAccess, TurboRemote } from "../../services/turbo-remote.ts";

export class FakeTurboRemote implements TurboRemote {
  /** Each directory pushed. */
  readonly pushes: string[] = [];
  /** Each token duration asked for. */
  readonly durations: string[] = [];
  readonly #artifacts: number;

  /** `artifacts` is the count each push reports. */
  constructor(artifacts = 0) {
    this.#artifacts = artifacts;
  }

  access(duration: string): TurboAccess {
    this.durations.push(duration);
    return { api: "https://turbo.fixture", team: "main", token: "token" };
  }

  async push(directory: string, _signer: Signer): Promise<number> {
    this.pushes.push(directory);
    return this.#artifacts;
  }
}
