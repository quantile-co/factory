// Vercel Container Registry: the job's OIDC token becomes a registry-only
// Vercel token through Vercel's built-in Container Registry app, which the
// team's OIDC policy limits to the push environment. An owner releases by
// pushing the revision to production.
import { copyImages, type SkopeoOptions } from "./skopeo.ts";
import { imageName, type Registry, slug } from "./types.ts";

const client = "cl_inrfNy8noLlhRrGbPEm0z47woXNcJVZ0";
const registry = "vcr.vercel.com";

export interface VcrOptions extends SkopeoOptions {
  readonly team: { readonly id: string; readonly slug: string };
  readonly project: string;
  /** The job's OIDC token for its default audience. */
  readonly token: () => Promise<string>;
}

export function vcr(options: VcrOptions): Registry {
  const { team, project } = options;
  if (
    !/^team_[A-Za-z0-9]+$/.test(team.id) ||
    !slug.test(team.slug) ||
    !slug.test(project)
  )
    throw new Error("Invalid Vercel identity");
  return {
    next: "An owner releases by pushing the revision to `production`.",
    push: async (files, commit) => {
      if (files.length === 0) throw new Error("Sign handed over no images");
      const images = files.map(({ name, file }) => ({
        daemon: imageName(name),
        file,
      }));
      const exchange = await fetch("https://api.vercel.com/login/oauth/token", {
        method: "POST",
        redirect: "error",
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
          client_id: client,
          subject_token_type: "urn:ietf:params:oauth:token-type:id_token",
          requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
          team_id_or_slug: team.id,
          subject_token: await options.token(),
        }),
      });
      // Vercel's token endpoint documents this shape; the value is checked.
      const { access_token: token } = (await exchange
        .json()
        .catch(() => ({}))) as { access_token?: unknown };
      if (!exchange.ok || typeof token !== "string" || token === "")
        throw new Error(
          `Vercel registry token exchange failed (HTTP ${exchange.status}); check the team's VCR OIDC policy`,
        );
      try {
        return copyImages(
          options,
          registry,
          team.id,
          token,
          images.map(({ daemon, file }) => ({
            target: `${registry}/${team.slug}/${project}/${daemon}:${commit}`,
            file,
          })),
        );
      } finally {
        await fetch("https://api.vercel.com/login/oauth/token/revoke", {
          method: "POST",
          redirect: "error",
          body: new URLSearchParams({
            client_id: client,
            token,
            token_type_hint: "access_token",
          }),
        }).catch(() => undefined);
      }
    },
  };
}
