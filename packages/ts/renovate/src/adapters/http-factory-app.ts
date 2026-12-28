// The FactoryApp over HTTP: the factory app's two Renovate routes, called
// with this run's OIDC token, which proves the call comes from renovate.yaml
// on main.
import {
  audience,
  factoryApi,
  type RenovateRoutes,
} from "@quantile-co/factory-check/types/renovate-contract.ts";
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import type { FactoryApp } from "../services/factory-app.ts";

export interface HttpFactoryAppOptions {
  /** This job's OIDC token for an audience. */
  readonly token: (audience: string) => Promise<string>;
  readonly wait: (milliseconds: number) => Promise<void>;
}

export class HttpFactoryApp implements FactoryApp {
  readonly #options: HttpFactoryAppOptions;

  constructor(options: HttpFactoryAppOptions) {
    this.#options = options;
  }

  // POST `body` to `route`, trying four times with a doubling wait between.
  async #post<Route extends keyof RenovateRoutes>(
    route: Route,
    body: RenovateRoutes[Route],
  ): Promise<void> {
    const token = await this.#options.token(audience);
    for (let attempt = 0; ; attempt += 1) {
      try {
        const response = await fetch(`${factoryApi}/${route}`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        });
        if (response.ok) return;
        throw new AppError(
          "upstream",
          `The factory app's ${route} failed (HTTP ${response.status}): ${await response.text()}`,
        );
      } catch (error) {
        if (attempt === 3) throw error;
        await this.#options.wait(1000 * 2 ** attempt);
      }
    }
  }

  async mark(commits: readonly string[]): Promise<void> {
    await this.#post("renovate", { commits });
  }

  async merge(sha: string): Promise<void> {
    await this.#post("renovate/merge", { sha });
  }
}
