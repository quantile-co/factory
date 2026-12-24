// Build's Push jobs: push what Sign handed over to an outside registry. Sign
// copied each file into the signed area, which only Sign writes, and passed
// its SHA-256 as a job output; this checks every download against that hash.
//   node push.ts npm   stage each tarball on npm for a maintainer to approve
//   node push.ts vcr   push each daemon image to Vercel Container Registry
//   node push.ts ghcr  push each public image to GitHub Container Registry
// It runs with pinned tools and never checks out or runs repository code, so
// it imports only Node built-ins and this package.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { pushPath } from "../../steps/sign.ts";
import type { Identity, Runner } from "../../types.ts";

/** What Push needs from the job host besides the runner. */
export interface Host {
  readonly identity: Identity;
  /** Fail unless `sha` is a verified signed commit that passed All. */
  readonly requireSignedCommit: (sha: string) => Promise<void>;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name] ?? "";
  if (value === "") throw new Error(`Missing ${name}`);
  return value;
}

// The files Sign handed over for this job: `<kind>/<name>` to SHA-256.
function handed(
  env: NodeJS.ProcessEnv,
  kind: string,
): Array<{ name: string; sha256: string }> {
  // Sign writes this job output as a JSON object; each entry is checked.
  const hashes = JSON.parse(
    required(env, "QUANTILE_FACTORY_PUSH_HASHES"),
  ) as Record<string, unknown>;
  const result = Object.entries(hashes)
    .filter(([key]) => key.startsWith(`${kind}/`))
    .map(([key, sha256]) => ({ name: key.slice(kind.length + 1), sha256 }));
  for (const { name, sha256 } of result)
    if (
      !/^[\w@+.=-]+$/.test(name) ||
      typeof sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(sha256)
    )
      throw new Error(`Invalid handoff entry ${kind}/${name}`);
  // The checks above narrow each hash to a string.
  return result as Array<{ name: string; sha256: string }>;
}

// Download one file Sign wrote and check it against the hash Sign passed.
function fetchSigned(
  runner: Runner,
  env: NodeJS.ProcessEnv,
  work: string,
  kind: string,
  { name, sha256 }: { readonly name: string; readonly sha256: string },
): string {
  const file = join(work, name);
  if (!runner.download("signed", `${pushPath(env)}/${kind}/${name}`, file))
    throw new Error(`Sign left no ${kind}/${name}`);
  const actual = createHash("sha256").update(readFileSync(file)).digest("hex");
  if (actual !== sha256)
    throw new Error(`${kind}/${name} does not match the SHA-256 Sign passed`);
  return file;
}

// The first file in an npm tarball is package/package.json for pnpm pack,
// but search every entry: a tar header is 512 bytes with the name first and
// the octal size at byte 124.
function packedManifest(tarball: Buffer): { name: string; version: string } {
  const tar = gunzipSync(tarball);
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    const name = header.subarray(0, 100).toString().replace(/\0.*$/s, "");
    if (name === "") break;
    const size = Number.parseInt(
      header.subarray(124, 136).toString().replace(/\0.*$/s, "").trim() || "0",
      8,
    );
    const start = offset + 512;
    if (name === "package/package.json")
      // npm requires the packed manifest to have a name and a version.
      return JSON.parse(tar.subarray(start, start + size).toString()) as {
        name: string;
        version: string;
      };
    offset = start + Math.ceil(size / 512) * 512;
  }
  throw new Error("The tarball has no package/package.json");
}

export async function pushNpm(
  runner: Runner,
  host: Host,
  env: NodeJS.ProcessEnv,
  work: string,
): Promise<void> {
  const npm = required(env, "QUANTILE_FACTORY_NPM");
  // The workflow generator writes this job variable as a JSON list of names.
  const names = JSON.parse(
    required(env, "QUANTILE_FACTORY_NPM_PACKAGES"),
  ) as string[];
  const sha = required(env, "GITHUB_SHA");
  const entries = handed(env, "npm");
  if (entries.length !== names.length)
    throw new Error(
      `Sign handed over ${entries.length} npm tarballs for ${names.length} packages`,
    );
  await host.requireSignedCommit(sha);
  // The trust relationship lets this token only read Sign's npm output.
  const reader = await runner.login("namespace-push-npm");
  // Check every tarball before staging any, so a bad one stages nothing.
  const files = entries.map((entry) => {
    const file = fetchSigned(reader, env, work, "npm", entry);
    const packed = packedManifest(readFileSync(file));
    const short = packed.name.split("/").at(-1) ?? "";
    if (
      !names.includes(packed.name) ||
      entry.name !== `${short}-${packed.version}.tgz`
    )
      throw new Error(
        `${entry.name} holds ${packed.name}@${packed.version}, not one of ${names.join(", ")}`,
      );
    return { file, packed, entry };
  });
  if (new Set(files.map(({ packed }) => packed.name)).size !== names.length)
    throw new Error("Sign handed over two tarballs of one package");
  // An empty user config leaves npm only the job's OIDC identity: no stored
  // token and no fallback. npm refuses unless the package trusts this
  // workflow, and a stage-only trust refuses anything but staging.
  const config = join(work, "npmrc");
  writeFileSync(config, "");
  const environment: NodeJS.ProcessEnv = {
    ...env,
    NPM_CONFIG_USERCONFIG: config,
  };
  for (const variable of ["GH_TOKEN", "NPM_TOKEN", "NODE_AUTH_TOKEN"])
    delete environment[variable];
  for (const { file, packed, entry } of files) {
    console.log(
      `Staging ${packed.name}@${packed.version} (sha256 ${entry.sha256}) from ${sha}`,
    );
    execFileSync(npm, ["stage", "publish", "--ignore-scripts", file], {
      cwd: work,
      env: environment,
      stdio: "inherit",
    });
  }
}

// Copy each image archive to its target tag with skopeo, logged in to
// `registry` with `token`, and return each pushed image by digest. The
// archives are Sign's checked output, so no signature policy applies.
function copyImages(
  skopeo: string,
  env: NodeJS.ProcessEnv,
  work: string,
  registry: string,
  username: string,
  token: string,
  images: ReadonlyArray<{ readonly target: string; readonly file: string }>,
): string[] {
  const run = (args: readonly string[], input?: string): string =>
    execFileSync(skopeo, args, {
      encoding: "utf8",
      env: { ...env, XDG_CONFIG_HOME: work, TMPDIR: work },
      input,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "inherit"],
    }).trim();
  const authfile = join(work, "auth.json");
  const policy = join(work, "policy.json");
  writeFileSync(
    policy,
    JSON.stringify({ default: [{ type: "insecureAcceptAnything" }] }),
  );
  run(
    [
      "login",
      "--authfile",
      authfile,
      "--username",
      username,
      "--password-stdin",
      registry,
    ],
    token,
  );
  chmodSync(authfile, 0o600);
  return images.map(({ target, file }, index) => {
    const digestfile = join(work, `${index}.digest`);
    run([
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
      `docker-archive:${file}`,
      `docker://${target}`,
    ]);
    const digest = readFileSync(digestfile, "utf8").trim();
    if (!/^sha256:[0-9a-f]{64}$/.test(digest))
      throw new Error("Invalid pushed image digest");
    const repository = target.replace(/:[^:/]+$/, "");
    run([
      "inspect",
      "--authfile",
      authfile,
      "--raw",
      `docker://${repository}@${digest}`,
    ]);
    return `${repository}@${digest}`;
  });
}

function summarize(
  env: NodeJS.ProcessEnv,
  sha: string,
  pushed: readonly string[],
  next: string,
): void {
  const tick = "`";
  writeFileSync(
    required(env, "GITHUB_STEP_SUMMARY"),
    `Pushed for ${tick}${sha}${tick}:${pushed.map((image) => `\n- ${tick}${image}${tick}`).join("")}\n\n${next}\n`,
    { flag: "a" },
  );
}

// Vercel's built-in Container Registry app; the team's OIDC policy limits it
// to the registry.
const vcrClient = "cl_inrfNy8noLlhRrGbPEm0z47woXNcJVZ0";
const registry = "vcr.vercel.com";
const slug = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;

export async function pushVcr(
  runner: Runner,
  host: Host,
  env: NodeJS.ProcessEnv,
  work: string,
): Promise<void> {
  const skopeo = required(env, "QUANTILE_FACTORY_SKOPEO");
  const sha = required(env, "GITHUB_SHA");
  const team = {
    id: required(env, "QUANTILE_FACTORY_VERCEL_TEAM_ID"),
    slug: required(env, "QUANTILE_FACTORY_VERCEL_TEAM_SLUG"),
  };
  const project = required(env, "QUANTILE_FACTORY_VERCEL_PROJECT");
  if (
    !/^team_[A-Za-z0-9]+$/.test(team.id) ||
    !slug.test(team.slug) ||
    !slug.test(project)
  )
    throw new Error("Invalid Vercel identity");
  const images = handed(env, "vcr").map((entry) => {
    const daemon = entry.name.replace(/\.image$/, "");
    if (!entry.name.endsWith(".image") || !slug.test(daemon))
      throw new Error(`Invalid image name ${entry.name}`);
    // The runner's own identity reads the signed area.
    return { daemon, file: fetchSigned(runner, env, work, "vcr", entry) };
  });
  if (images.length === 0) throw new Error("Sign handed over no images");
  const exchange = await fetch("https://api.vercel.com/login/oauth/token", {
    method: "POST",
    redirect: "error",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      client_id: vcrClient,
      subject_token_type: "urn:ietf:params:oauth:token-type:id_token",
      requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
      team_id_or_slug: team.id,
      subject_token: await host.identity.token(),
    }),
  });
  // Vercel's token endpoint documents this shape; the value is checked.
  const { access_token: token } = (await exchange.json().catch(() => ({}))) as {
    access_token?: unknown;
  };
  if (!exchange.ok || typeof token !== "string" || token === "")
    throw new Error(
      `Vercel registry token exchange failed (HTTP ${exchange.status}); check the team's VCR OIDC policy`,
    );
  try {
    const pushed = copyImages(
      skopeo,
      env,
      work,
      registry,
      team.id,
      token,
      images.map(({ daemon, file }) => ({
        target: `${registry}/${team.slug}/${project}/${daemon}:${sha}`,
        file,
      })),
    );
    const tick = "`";
    summarize(
      env,
      sha,
      pushed,
      `An owner releases by pushing ${tick}${sha}${tick} to ${tick}production${tick}.`,
    );
  } finally {
    await fetch("https://api.vercel.com/login/oauth/token/revoke", {
      method: "POST",
      redirect: "error",
      body: new URLSearchParams({
        client_id: vcrClient,
        token,
        token_type_hint: "access_token",
      }),
    }).catch(() => console.error("Vercel registry token revocation failed."));
  }
}

// Push > ghcr: GitHub's registry takes the job token with packages: write,
// and each image is tagged with the revision and, being from main, latest.
// The image's source label links its package to this repository.
const ghcrRegistry = "ghcr.io";

export async function pushGhcr(
  runner: Runner,
  host: Host,
  env: NodeJS.ProcessEnv,
  work: string,
): Promise<void> {
  const skopeo = required(env, "QUANTILE_FACTORY_SKOPEO");
  const sha = required(env, "GITHUB_SHA");
  const token = required(env, "GH_TOKEN");
  const owner = required(env, "GITHUB_REPOSITORY_OWNER");
  if (!slug.test(owner)) throw new Error("Invalid GITHUB_REPOSITORY_OWNER");
  const images = handed(env, "ghcr").map((entry) => {
    const name = entry.name.replace(/\.image$/, "");
    if (!entry.name.endsWith(".image") || !slug.test(name))
      throw new Error(`Invalid image name ${entry.name}`);
    return { name, entry };
  });
  if (images.length === 0) throw new Error("Sign handed over no images");
  await host.requireSignedCommit(sha);
  const files = images.map(({ name, entry }) => ({
    name,
    // The runner's own identity reads the signed area.
    file: fetchSigned(runner, env, work, "ghcr", entry),
  }));
  const pushed = copyImages(
    skopeo,
    env,
    work,
    ghcrRegistry,
    owner,
    token,
    files.flatMap(({ name, file }) =>
      [sha, "latest"].map((tag) => ({
        target: `${ghcrRegistry}/${owner}/${name}:${tag}`,
        file,
      })),
    ),
  );
  summarize(
    env,
    sha,
    [...new Set(pushed)],
    "Anyone can pull these once each package is public.",
  );
}
