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
const branch = "production";
// Vercel's built-in Container Registry app; the team's OIDC policy limits it to the registry.
const vcrClient = "cl_inrfNy8noLlhRrGbPEm0z47woXNcJVZ0";
const slug = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;

export interface Daemon {
  /** Image name under the Vercel project in the registry, such as `worker`. */
  name: string;
  /** Nix installable that builds the image archive, such as `.#worker-image`. */
  installable: string;
  /** The daemon's Containerfile on main; Build replaces its single FROM line. */
  containerfile: string;
}

export interface BuildOptions {
  /** `owner/name`; Vercel builds this repository's `production` branch. */
  repository: string;
  /** The main revision to release. Test must have passed on it. */
  sha: string;
  /** Job token with `contents: write` and `actions: read`. */
  token: string;
  /** The job's OIDC request URL and token (`id-token: write`). */
  oidc: { url: string; token: string };
  team: { id: string; slug: string };
  project: string;
  daemons: readonly Daemon[];
  scratchDirectory: string;
  summaryFile: string;
  signal?: AbortSignal;
  request?: typeof fetch;
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

// Stage a tested main revision for Vercel: push each daemon's Nix image to
// Vercel Container Registry, then fast-forward `production` to a generated
// commit of main's tree with the images pinned by digest. Vercel builds and
// stages `production`; a Vercel Owner promotes. Returns the new commit, or
// undefined when there was nothing to release. Credentials never reach
// `execute`; it only runs nix and skopeo.
export async function build(
  options: BuildOptions,
  execute: Execute,
): Promise<string | undefined> {
  const { repository, sha, team, project, signal } = options;
  if (
    !/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repository) ||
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
  const github = async (path: string, method = "GET", body?: unknown) => {
    const response = await request(
      `https://api.github.com/repos/${repository}/${path}`,
      {
        method,
        redirect: "error",
        signal,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${options.token}`,
          "X-GitHub-Api-Version": "2022-11-28",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
    );
    if (!response.ok)
      throw new Error(
        `GitHub ${method} ${path.split("?")[0]} failed (HTTP ${response.status})`,
      );
    return (await response.json()) as unknown;
  };
  const note = (message: string) =>
    appendFileSync(options.summaryFile, `${message}\n`);

  // Build runs by hand; it only ships a revision Test already passed on main.
  const runs = object(
    await github(
      `actions/workflows/test.yaml/runs?branch=main&head_sha=${sha}&status=success&per_page=100`,
    ),
  ).workflow_runs;
  if (
    !Array.isArray(runs) ||
    !runs.some(
      (run) =>
        object(run).head_sha === sha &&
        object(run).path === ".github/workflows/test.yaml" &&
        object(run).conclusion === "success",
    )
  )
    throw new Error(`Test has not passed on main for ${sha}; run Test first`);

  // Never release a revision that main has already moved past.
  if (object(object(await github("git/ref/heads/main")).object).sha !== sha) {
    note(`Skipped: \`main\` no longer points to \`${sha}\`.`);
    return undefined;
  }
  const refs = await github(`git/matching-refs/heads/${branch}`);
  if (!Array.isArray(refs)) throw new Error("Malformed ref listing");
  const head = object(
    object(refs.find((ref) => object(ref).ref === `refs/heads/${branch}`))
      .object,
  ).sha;
  if (typeof head === "string") {
    const message = String(object(await github(`git/commits/${head}`)).message);
    const previous = /^Source-Commit: ([0-9a-f]{40})$/m.exec(message)?.[1];
    if (previous === undefined)
      throw new Error(`The ${branch} head is not a Build commit`);
    const status = object(await github(`compare/${previous}...${sha}`)).status;
    if (status === "identical") {
      note(`Skipped: \`${branch}\` already releases \`${sha}\`.`);
      return undefined;
    }
    if (status !== "ahead")
      throw new Error(`Refusing to move ${branch} off main's history`);
  }

  const entries: unknown[] = [];
  const images: string[] = [];
  for (const daemon of options.daemons) {
    const file = object(
      await github(
        `contents/${daemon.containerfile.split("/").map(encodeURIComponent).join("/")}?ref=${sha}`,
      ),
    );
    if (file.encoding !== "base64" || typeof file.content !== "string")
      throw new Error(`Cannot read ${daemon.containerfile}`);
    const lines = Buffer.from(file.content, "base64")
      .toString("utf8")
      .split("\n");
    const from = lines.flatMap((line, index) =>
      /^FROM\s/i.test(line) ? [index] : [],
    );
    if (from.length !== 1)
      throw new Error(`${daemon.containerfile} needs exactly one FROM line`);
    const image = await publish(options, daemon, execute, request);
    lines[from[0]] = `FROM ${image}`;
    images.push(image);
    entries.push({
      path: daemon.containerfile,
      mode: "100644",
      type: "blob",
      content: lines.join("\n"),
    });
  }

  const source = object(object(await github(`git/commits/${sha}`)).tree).sha;
  const root = object(await github(`git/trees/${source}`)).tree;
  if (!Array.isArray(root)) throw new Error("Malformed source tree");
  // A job token cannot write workflow files, and `production` runs none.
  const dotGithub = object(
    root.find((entry) => object(entry).path === ".github"),
  );
  if (typeof dotGithub.sha === "string") {
    const kept = object(await github(`git/trees/${dotGithub.sha}`)).tree;
    if (!Array.isArray(kept)) throw new Error("Malformed .github tree");
    const rest = kept
      .map(object)
      .filter((entry) => entry.path !== "workflows")
      .map(({ path, mode, type, sha }) => ({ path, mode, type, sha }));
    entries.push({
      path: ".github",
      mode: "040000",
      type: "tree",
      sha: rest.length
        ? object(await github("git/trees", "POST", { tree: rest })).sha
        : null,
    });
  }
  const tree = object(
    await github("git/trees", "POST", { base_tree: source, tree: entries }),
  ).sha;
  const commit = object(
    await github("git/commits", "POST", {
      message: [
        `release: main ${sha.slice(0, 7)}`,
        "",
        `Source-Commit: ${sha}`,
        ...images.map((image) => `Image: ${image}`),
        "",
      ].join("\n"),
      tree,
      parents: typeof head === "string" ? [head] : [],
    }),
  );
  if (typeof commit.sha !== "string" || !/^[0-9a-f]{40}$/.test(commit.sha))
    throw new Error("Invalid Build commit");
  // A non-forced update fails if anything else moved the branch meanwhile.
  if (typeof head === "string")
    await github(`git/refs/heads/${branch}`, "PATCH", {
      sha: commit.sha,
      force: false,
    });
  else
    await github("git/refs", "POST", {
      ref: `refs/heads/${branch}`,
      sha: commit.sha,
    });
  note(
    `Advanced \`${branch}\` to \`${commit.sha}\` (signed: ${object(commit.verification).verified === true}) from main \`${sha}\`${images.map((image) => `\n- \`${image}\``).join("")}\n\nA Vercel Owner promotes the staged deployment.`,
  );
  return commit.sha;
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
