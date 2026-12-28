// A Cache for tests: it records each manifest it was checked against and
// answers with the hooks and the report the test gave it.
import type { Hook } from "@quantile-co/factory-runner/types/hook.ts";
import type { Cache, Used } from "../../services/cache.ts";
import type { Manifest } from "../../types/manifest.ts";

export interface FakeCacheOptions {
  readonly name: string;
  /** What the hook adds to the command's environment. */
  readonly env?: NodeJS.ProcessEnv;
  readonly used?: Used;
}

export class FakeCache implements Cache {
  /** Each manifest `verify` was called with. */
  readonly verified: (Manifest | undefined)[] = [];
  /** `setup` and `teardown`, in the order the hook ran them. */
  readonly events: string[] = [];
  readonly #options: FakeCacheOptions;

  constructor(options: FakeCacheOptions) {
    this.#options = options;
  }

  verify(manifest: Manifest | undefined): string {
    this.verified.push(manifest);
    return `${this.#options.name}: checked.`;
  }

  hooks(): readonly Hook[] {
    return [
      {
        setup: async () => {
          this.events.push("setup");
          return {
            env: this.#options.env,
            teardown: async () => {
              this.events.push("teardown");
            },
          };
        },
      },
    ];
  }

  async report(): Promise<Used> {
    this.events.push("report");
    return (
      this.#options.used ?? {
        report: {},
        message: `nothing from ${this.#options.name}`,
      }
    );
  }
}
