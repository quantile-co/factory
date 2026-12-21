// Build's Push jobs: push what Sign handed over to an outside registry. Each
// runs only this file, inlined into the workflow, with tools from Nix, and
// never checks out or runs repository code. Sign copied each file into
// Namespace's signed namespace, which only Sign writes, and passed its
// SHA-256 as a job output; this checks every download against that hash.
//   node push.ts npm   stage the tarball on npm for a maintainer to approve
//   node push.ts vcr   push each daemon image to Vercel Container Registry
// It imports only Node built-ins.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

const env = process.env;
function required(name: string): string {
  const value = env[name] ?? "";
  if (value === "") throw new Error(`Missing ${name}`);
  return value;
}
const work = mkdtempSync(join(required("RUNNER_TEMP"), "push-"));
const sha = required("GITHUB_SHA");
const repository = required("GITHUB_REPOSITORY");

function run(
  program: string,
  args: readonly string[],
  extra: NodeJS.ProcessEnv = {},
  input?: string,
): string {
  return execFileSync(program, args, {
    encoding: "utf8",
    env: { ...env, XDG_CONFIG_HOME: work, TMPDIR: work, ...extra },
    input,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "inherit"],
  }).trim();
}

// The files Sign handed over for this job: `<kind>/<name>` to SHA-256.
function handed(kind: string): Array<{ name: string; sha256: string }> {
  // Sign writes this job output as a JSON object; each entry is checked.
  const hashes = JSON.parse(required("PUSH_HASHES")) as Record<string, unknown>;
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
  nsc: string,
  kind: string,
  name: string,
  sha256: string,
  keychain?: string,
): string {
  const short = repository.split("/")[1] ?? "";
  if (!/^[\w.-]+$/.test(short) || !/^[0-9a-f]{40}$/.test(sha))
    throw new Error("Invalid GITHUB_REPOSITORY or GITHUB_SHA");
  const file = join(work, name);
  run(nsc, [
    ...(keychain === undefined ? [] : ["--keychain", keychain]),
    "artifact",
    "download",
    `${short}/push/${sha}/${kind}/${name}`,
    file,
    "--namespace",
    "signed",
  ]);
  const actual = createHash("sha256").update(readFileSync(file)).digest("hex");
  if (actual !== sha256)
    throw new Error(`${kind}/${name} does not match the SHA-256 Sign passed`);
  return file;
}

async function oidc(audience?: string): Promise<string> {
  const request = new URL(required("ACTIONS_ID_TOKEN_REQUEST_URL"));
  if (audience !== undefined) request.searchParams.set("audience", audience);
  const response = await fetch(request, {
    headers: {
      Authorization: `bearer ${required("ACTIONS_ID_TOKEN_REQUEST_TOKEN")}`,
    },
  });
  if (!response.ok)
    throw new Error(`GitHub OIDC token request failed (${response.status})`);
  // GitHub's OIDC token endpoint documents this shape; the value is checked.
  const { value } = (await response.json()) as { value?: string };
  if (value === undefined || value === "")
    throw new Error("GitHub returned no OIDC token");
  return value;
}

// The commit must carry a verified signature and have passed All.
async function requireSignedCommit(): Promise<void> {
  const api = `${env.GITHUB_API_URL ?? "https://api.github.com"}/repos/${repository}/commits/${sha}`;
  const get = async (url: string) => {
    const response = await fetch(url, {
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${required("GH_TOKEN")}`,
      },
    });
    if (!response.ok)
      throw new Error(`GitHub returned ${response.status} for ${url}`);
    // GitHub's REST API documents both shapes; the checks below read them.
    return (await response.json()) as {
      commit?: { verification?: { verified?: boolean } };
      check_runs?: Array<{ conclusion?: string }>;
    };
  };
  if ((await get(api)).commit?.verification?.verified !== true)
    throw new Error(`${sha} is not a verified signed commit`);
  const runs = await get(`${api}/check-runs?check_name=All&status=completed`);
  if (!(runs.check_runs ?? []).some((run) => run.conclusion === "success"))
    throw new Error(`${sha} has not passed All`);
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

async function pushNpm(): Promise<void> {
  const nsc = required("PUSH_NSC");
  const npm = required("PUSH_NPM");
  const name = required("NPM_PACKAGE");
  const [entry, ...rest] = handed("npm");
  if (entry === undefined || rest.length > 0)
    throw new Error("Sign handed over no single npm tarball");
  await requireSignedCommit();
  // The trust relationship lets this token only read Sign's npm output.
  run(nsc, [
    "auth",
    "exchange-oidc-token",
    "--keychain",
    "push-npm",
    "--tenant_id",
    required("NAMESPACE_TENANT"),
    "--token",
    await oidc("namespace-push-npm"),
    "--duration",
    "15m",
  ]);
  const file = fetchSigned(nsc, "npm", entry.name, entry.sha256, "push-npm");
  const packed = packedManifest(readFileSync(file));
  const short = name.split("/").at(-1) ?? "";
  if (packed.name !== name || entry.name !== `${short}-${packed.version}.tgz`)
    throw new Error(
      `${entry.name} holds ${packed.name}@${packed.version}, not ${name}`,
    );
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
  console.log(
    `Staging ${name}@${packed.version} (sha256 ${entry.sha256}) from ${sha}`,
  );
  execFileSync(npm, ["stage", "publish", "--ignore-scripts", file], {
    cwd: work,
    env: environment,
    stdio: "inherit",
  });
}

// Vercel's built-in Container Registry app; the team's OIDC policy limits it
// to the registry.
const vcrClient = "cl_inrfNy8noLlhRrGbPEm0z47woXNcJVZ0";
const registry = "vcr.vercel.com";
const slug = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;

async function pushVcr(): Promise<void> {
  const nsc = required("PUSH_NSC");
  const skopeo = required("PUSH_SKOPEO");
  const team = {
    id: required("VERCEL_TEAM_ID"),
    slug: required("VERCEL_TEAM_SLUG"),
  };
  const project = required("VERCEL_PROJECT");
  if (
    !/^team_[A-Za-z0-9]+$/.test(team.id) ||
    !slug.test(team.slug) ||
    !slug.test(project)
  )
    throw new Error("Invalid Vercel identity");
  const images = handed("vcr").map((entry) => {
    const daemon = entry.name.replace(/\.image$/, "");
    if (!entry.name.endsWith(".image") || !slug.test(daemon))
      throw new Error(`Invalid image name ${entry.name}`);
    // The runner's own Namespace identity reads the signed namespace.
    return { daemon, file: fetchSigned(nsc, "vcr", entry.name, entry.sha256) };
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
      subject_token: await oidc(),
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
    const authfile = join(work, "auth.json");
    // The images are Sign's checked output, so no signature policy applies.
    const policy = join(work, "policy.json");
    writeFileSync(
      policy,
      JSON.stringify({ default: [{ type: "insecureAcceptAnything" }] }),
    );
    run(
      skopeo,
      [
        "login",
        "--authfile",
        authfile,
        "--username",
        team.id,
        "--password-stdin",
        registry,
      ],
      {},
      token,
    );
    chmodSync(authfile, 0o600);
    const pushed: string[] = [];
    for (const { daemon, file } of images) {
      const target = `${registry}/${team.slug}/${project}/${daemon}`;
      const digestfile = join(work, `${daemon}.digest`);
      run(skopeo, [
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
        `docker://${target}:${sha}`,
      ]);
      const digest = readFileSync(digestfile, "utf8").trim();
      if (!/^sha256:[0-9a-f]{64}$/.test(digest))
        throw new Error("Invalid pushed image digest");
      run(skopeo, [
        "inspect",
        "--authfile",
        authfile,
        "--raw",
        `docker://${target}@${digest}`,
      ]);
      pushed.push(`${target}@${digest}`);
    }
    const tick = "`";
    writeFileSync(
      required("GITHUB_STEP_SUMMARY"),
      `Pushed for ${tick}${sha}${tick}:${pushed.map((image) => `\n- ${tick}${image}${tick}`).join("")}\n\nAn owner releases by pushing ${tick}${sha}${tick} to ${tick}production${tick}.\n`,
      { flag: "a" },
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

try {
  const target = process.argv[2];
  if (target === "npm") await pushNpm();
  else if (target === "vcr") await pushVcr();
  else throw new Error("Usage: push.ts npm|vcr");
} finally {
  rmSync(work, { recursive: true, force: true });
}
