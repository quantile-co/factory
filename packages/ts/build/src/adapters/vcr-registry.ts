// Vercel Container Registry: the job's OIDC token becomes a registry-only
// Vercel token through Vercel's built-in Container Registry app, which the
// team's OIDC policy limits to the push environment. An owner releases by
// pushing the revision to production.
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import type { Registry } from "../services/registry.ts";
import { imageName, slug } from "../types/image.ts";
import type { Checked } from "../types/pushable.ts";
import { copyImages, type SkopeoOptions } from "./skopeo.ts";

const client = "cl_inrfNy8noLlhRrGbPEm0z47woXNcJVZ0";
const registry = "vcr.vercel.com";
const tokens = "https://api.vercel.com/login/oauth/token";

export interface VcrOptions extends SkopeoOptions {
  readonly team: { readonly id: string; readonly slug: string };
  readonly project: string;
  /** The job's OIDC token for its default audience. */
  readonly token: () => Promise<string>;
}

export class VcrRegistry implements Registry {
  readonly next = "An owner releases by pushing the revision to `production`.";
  readonly #options: VcrOptions;

  constructor(options: VcrOptions) {
    const { team, project } = options;
    if (
      !/^team_[A-Za-z0-9]+$/u.test(team.id) ||
      !slug.test(team.slug) ||
      !slug.test(project)
    )
      throw new AppError("invalid", "Invalid Vercel identity");
    this.#options = options;
  }

  async push(files: readonly Checked[], commit: string): Promise<string[]> {
    if (files.length === 0)
      throw new AppError("invalid", "Sign passed no images");
    const { team, project } = this.#options;
    const images = files.map(({ name, file }) => ({
      target: `${registry}/${team.slug}/${project}/${imageName(name)}:${commit}`,
      file,
    }));
    const exchange = await fetch(tokens, {
      method: "POST",
      redirect: "error",
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        client_id: client,
        subject_token_type: "urn:ietf:params:oauth:token-type:id_token",
        requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
        team_id_or_slug: team.id,
        subject_token: await this.#options.token(),
      }),
    });
    // Vercel's token endpoint documents this shape; the value is checked.
    const { access_token: token } = (await exchange
      .json()
      .catch(() => ({}))) as { access_token?: unknown };
    if (!exchange.ok || typeof token !== "string" || token === "")
      throw new AppError(
        "upstream",
        `Vercel registry token exchange failed (HTTP ${exchange.status}); check the team's VCR OIDC policy`,
      );
    try {
      return copyImages(this.#options, registry, team.id, token, images);
    } finally {
      await fetch(`${tokens}/revoke`, {
        method: "POST",
        redirect: "error",
        body: new URLSearchParams({
          client_id: client,
          token,
          token_type_hint: "access_token",
        }),
      }).catch(() => undefined);
    }
  }
}
