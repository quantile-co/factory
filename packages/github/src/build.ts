import {
  appendFileSync,
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import type { Execute } from "./index.ts";

const registry = "vcr.vercel.com";
// Vercel's built-in Container Registry app; the team's OIDC policy limits it to the registry.
const vcrClient = "cl_inrfNy8noLlhRrGbPEm0z47woXNcJVZ0";
const slug = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;

export interface Daemon {
  /** Image name under the Vercel project in the registry, such as `worker`. */
  readonly name: string;
  /** Nix installable that builds the image archive, such as `.#worker-image`. */
  readonly installable: string;
}

export interface BuildOptions {
  /** The main revision; each image is tagged with it. */
  readonly sha: string;
  /** The job's OIDC request URL and token (`id-token: write`). */
  readonly oidc: { readonly url: string; readonly token: string };
  readonly team: { readonly id: string; readonly slug: string };
  readonly project: string;
  readonly daemons: readonly Daemon[];
  readonly scratchDirectory: string;
  readonly summaryFile: string;
  readonly signal?: AbortSignal;
  readonly request?: typeof fetch;
}

function object(value: unknown): Record<string, unknown> {
  // Any non-null object can be read by key; readers check each value.
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

// Push each daemon's Nix image to Vercel Container Registry, tagged with the
// main revision. The app's vercel.ts writes each daemon's Containerfile FROM
// the tag in VERCEL_GIT_COMMIT_SHA, so a deployment of the same revision runs
// exactly this image. Build never writes to Git; an owner releases by
// pushing the revision to `production`. Returns the pushed digest references.
// Credentials never reach `execute`; it only runs nix and skopeo.
export async function build(
  options: BuildOptions,
  execute: Execute,
): Promise<string[]> {
  const { sha, team, project } = options;
  if (
    !/^[0-9a-f]{40}$/.test(sha) ||
    !/^team_[A-Za-z0-9]+$/.test(team.id) ||
    !slug.test(team.slug) ||
    !slug.test(project) ||
    !options.daemons.every(({ name }) => slug.test(name)) ||
    !isAbsolute(options.scratchDirectory) ||
    !isAbsolute(options.summaryFile)
  )
    throw new Error("Invalid build identity");
  const request = options.request ?? fetch;
  const images: string[] = [];
  for (const daemon of options.daemons)
    images.push(await publish(options, daemon, execute, request));
  appendFileSync(
    options.summaryFile,
    `Published for \`${sha}\`:${images.map((image) => `\n- \`${image}\``).join("")}\n\nAn owner releases by pushing \`${sha}\` to \`production\`.\n`,
  );
  return images;
}

// Build one daemon image with Nix, push it with a registry-only token and
// return its digest reference once the registry serves it.
async function publish(
  options: BuildOptions,
  daemon: Daemon,
  execute: Execute,
  request: typeof fetch,
): Promise<string> {
  const { team, signal } = options;
  const repository = `${registry}/${team.slug}/${options.project}/${daemon.name}`;
  const archive = await execute(
    "nix",
    ["build", daemon.installable, "--no-link", "--print-out-paths"],
    { signal, inheritStderr: true },
  );
  if (!/^\/nix\/store\/\S+$/.test(archive))
    throw new Error("Expected one Nix image output");

  const identity = object(
    await (
      await request(options.oidc.url, {
        headers: { Authorization: `bearer ${options.oidc.token}` },
        redirect: "error",
        signal,
      })
    )
      .json()
      .catch(() => undefined),
  ).value;
  if (typeof identity !== "string")
    throw new Error("GitHub OIDC token unavailable");
  const exchange = await request("https://api.vercel.com/login/oauth/token", {
    method: "POST",
    redirect: "error",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      client_id: vcrClient,
      subject_token_type: "urn:ietf:params:oauth:token-type:id_token",
      requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
      team_id_or_slug: team.id,
      subject_token: identity,
    }),
    signal,
  });
  const token = object(
    await exchange.json().catch(() => undefined),
  ).access_token;
  if (!exchange.ok || typeof token !== "string" || token === "")
    throw new Error(
      `Vercel registry token exchange failed (HTTP ${exchange.status}); check the team's VCR OIDC policy`,
    );

  const directory = mkdtempSync(join(options.scratchDirectory, "vcr-"));
  const authfile = join(directory, "auth.json");
  const digestfile = join(directory, "digest");
  // The source is this job's own Nix output, so no signature policy applies.
  const policy = join(directory, "policy.json");
  writeFileSync(
    policy,
    JSON.stringify({ default: [{ type: "insecureAcceptAnything" }] }),
  );
  try {
    await execute(
      "skopeo",
      [
        "login",
        "--authfile",
        authfile,
        "--username",
        team.id,
        "--password-stdin",
        registry,
      ],
      { signal, input: token, inheritStderr: true },
    );
    chmodSync(authfile, 0o600);
    await execute(
      "skopeo",
      [
        "--policy",
        policy,
        "copy",
        "--authfile",
        authfile,
        "--digestfile",
        digestfile,
        "--format",
        "oci",
        "--dest-compress-format",
        "zstd",
        `docker-archive:${archive}`,
        `docker://${repository}:${options.sha}`,
      ],
      { signal, inheritStderr: true },
    );
    const digest = readFileSync(digestfile, "utf8").trim();
    if (!/^sha256:[0-9a-f]{64}$/.test(digest))
      throw new Error("Invalid published image digest");
    const image = `${repository}@${digest}`;
    await execute(
      "skopeo",
      ["inspect", "--authfile", authfile, "--raw", `docker://${image}`],
      { signal, inheritStderr: true },
    );
    return image;
  } finally {
    rmSync(directory, { recursive: true, force: true });
    await request("https://api.vercel.com/login/oauth/token/revoke", {
      method: "POST",
      redirect: "error",
      body: new URLSearchParams({
        client_id: vcrClient,
        token,
        token_type_hint: "access_token",
      }),
      signal,
    }).catch(() => console.error("Vercel registry token revocation failed."));
  }
}
