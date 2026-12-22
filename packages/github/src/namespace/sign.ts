// Main's Sign job: sign and push what the All job built. It runs only this
// file, unsigned.ts and cache-list.ts, inlined into the workflow, with Node and nsc from Nix,
// and it never checks out or runs repository code. It fetches All's archive
// from Namespace's unsigned namespace and checks it against the SHA-256 All
// passed as a job output. It then reveals the cache signing key with the
// job's GitHub OIDC token, signs the Turbo artifacts and Nix narinfos, and
// pushes them to the Namespace Turbo cache and to Cachix or the Namespace Nix
// cache. In Build it also copies what the Push jobs push into Namespace's
// signed namespace and passes them each file's SHA-256 as a job output.
// Finally it signs the code job's report of the pnpm, Turbo and Go entries it
// used into the repository's cache list, which the volume check trusts. It
// imports only Node built-ins, unsigned.ts and cache-list.ts.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  downloadList,
  keySigner,
  listPath,
  parseReport,
  updateList,
} from "#namespace/cache-list.ts";
import { archivePath, published, readArchive } from "#namespace/unsigned.ts";

const env = process.env;
function required(name: string): string {
  const value = env[name] ?? "";
  if (value === "") throw new Error(`Missing ${name}`);
  return value;
}
const nsc = required("SIGN_NSC");
const provider = required("NIX_CACHE_PROVIDER");
const publicKey = (env.NIX_CACHE_PUBLIC_KEY ?? "").trim();
const work = mkdtempSync(join(required("RUNNER_TEMP"), "sign-"));
const unsigned = join(work, "unsigned");

function nscRun(args: readonly string[], keychain?: string): string {
  return execFileSync(
    nsc,
    keychain === undefined ? args : ["--keychain", keychain, ...args],
    {
      encoding: "utf8",
      env: { ...env, XDG_CONFIG_HOME: work, TMPDIR: work },
      stdio: ["ignore", "pipe", "inherit"],
    },
  ).trim();
}

// Exchange the job's OIDC token for a Namespace token that may reveal only
// this Vault object, in a keychain removed when the job ends.
async function reveal(audience: string, object: string): Promise<string> {
  const request = new URL(required("ACTIONS_ID_TOKEN_REQUEST_URL"));
  request.searchParams.set("audience", audience);
  const response = await fetch(request, {
    headers: {
      Authorization: `bearer ${required("ACTIONS_ID_TOKEN_REQUEST_TOKEN")}`,
    },
  });
  if (!response.ok)
    throw new Error(`GitHub OIDC token request failed (${response.status})`);
  // GitHub's OIDC token endpoint documents this shape; the value is checked.
  const { value: jwt } = (await response.json()) as { value?: string };
  if (jwt === undefined || jwt === "")
    throw new Error("GitHub returned no OIDC token");
  nscRun(
    [
      "auth",
      "exchange-oidc-token",
      "--tenant_id",
      required("NAMESPACE_TENANT"),
      "--token",
      jwt,
      "--duration",
      "15m",
    ],
    audience,
  );
  const envdef = join(work, `${audience}.envdef`);
  writeFileSync(envdef, `VALUE=${object}\n`, { mode: 0o600 });
  const exported = nscRun(["vault", "export", "--envdef", envdef], audience)
    .split("\n")
    .at(-1);
  if (exported === undefined || !exported.startsWith(work))
    throw new Error("Unexpected Vault export path");
  const value = /^VALUE=(.+)$/m.exec(readFileSync(exported, "utf8"))?.[1];
  rmSync(exported, { force: true });
  if (value === undefined || value.trim() === "")
    throw new Error(`Vault object for ${audience} is empty`);
  return value.trim();
}

// Main's report replaces the pnpm rows and this workflow's section of the
// signed list. Sign jobs run one at a time, so none loses another's update.
function signList(sign: (message: string) => string): void {
  const report = join(unsigned, "report.json");
  if (!existsSync(report)) return;
  const repository = required("GITHUB_REPOSITORY");
  const workflow = /\/\.github\/workflows\/([\w.-]+)\.ya?ml@/.exec(
    required("GITHUB_WORKFLOW_REF"),
  )?.[1];
  if (workflow === undefined) throw new Error("Invalid GITHUB_WORKFLOW_REF");
  const file = join(work, "cache-list.json");
  writeFileSync(
    file,
    updateList(
      downloadList(nsc, repository, publicKey),
      repository,
      workflow,
      parseReport(readFileSync(report, "utf8")),
      sign,
    ),
  );
  nscRun([
    "artifact",
    "upload",
    file,
    listPath(repository),
    "--namespace",
    "signed",
  ]);
  console.log(`Signed the ${workflow} section of the cache list.`);
}

function files(directory: string): string[] {
  return existsSync(directory) ? readdirSync(directory).sort() : [];
}

// The proxy in Check and Test accepts only artifacts with this signature.
async function pushTurbo(sign: (message: string) => string): Promise<number> {
  const directory = join(unsigned, "turbo");
  const hashes = files(directory).filter((name) =>
    /^[0-9A-Za-z_-]+$/.test(name),
  );
  if (hashes.length === 0) return 0;
  // nsc's JSON output has these fields; the check below rejects missing ones.
  const setup = JSON.parse(
    nscRun([
      "cache",
      "turborepo",
      "setup",
      "--team",
      required("TURBO_TEAM"),
      "--token_duration",
      "1h",
      "-o",
      "json",
    ]),
  ) as { api?: string; team?: string; token?: string };
  if (
    setup.api === undefined ||
    setup.api === "" ||
    setup.team === undefined ||
    setup.team === "" ||
    setup.token === undefined ||
    setup.token === ""
  )
    throw new Error("Namespace returned no Turbo cache token");
  for (const hash of hashes) {
    const body = readFileSync(join(directory, hash));
    const digest = createHash("sha256").update(body).digest("hex");
    const headers: Record<string, string> = {
      Authorization: `Bearer ${setup.token}`,
      "Content-Type": "application/octet-stream",
      "x-artifact-tag": sign(
        `turbo-artifact-1;${setup.team};${hash};sha256:${digest}`,
      ),
    };
    const duration = join(directory, `${hash}.duration`);
    if (existsSync(duration))
      headers["x-artifact-duration"] = readFileSync(duration, "utf8").trim();
    const url = new URL(
      `${setup.api.replace(/\/+$/, "")}/v8/artifacts/${hash}`,
    );
    url.searchParams.set("slug", setup.team);
    const response = await fetch(url, {
      method: "PUT",
      headers,
      body: new Uint8Array(body),
    });
    if (!response.ok)
      throw new Error(`Turbo upload of ${hash} failed (${response.status})`);
  }
  return hashes.length;
}

interface NarInfo {
  readonly file: string;
  readonly fields: Map<string, string>;
  readonly text: string;
}
function narinfos(directory: string): NarInfo[] {
  const result = files(directory)
    .filter((name) => name.endsWith(".narinfo"))
    .map((name) => {
      const text = readFileSync(join(directory, name), "utf8");
      const fields = new Map<string, string>();
      for (const line of text.split("\n")) {
        const separator = line.indexOf(": ");
        if (separator > 0)
          fields.set(line.slice(0, separator), line.slice(separator + 2));
      }
      return { file: name, fields, text };
    });
  // Push references before the paths that need them.
  const byPath = new Map(
    result.map((info) => [info.fields.get("StorePath"), info]),
  );
  const ordered: NarInfo[] = [];
  const seen = new Set<NarInfo>();
  const visit = (info: NarInfo) => {
    if (seen.has(info)) return;
    seen.add(info);
    for (const reference of references(info)) {
      const dependency = byPath.get(`/nix/store/${reference}`);
      if (dependency !== undefined) visit(dependency);
    }
    ordered.push(info);
  };
  for (const info of result) visit(info);
  return ordered;
}
// All leaves out paths that cache.nixos.org or Cachix already serve, but any
// branch can write its archive's namespace, so check again. Push only the
// rest.
async function unpublished(infos: readonly NarInfo[]): Promise<NarInfo[]> {
  const hash = (info: NarInfo) =>
    field(info, "StorePath").slice("/nix/store/".length, 43);
  const served = await published(infos.map(hash), [
    "https://cache.nixos.org",
    `https://${required("CACHIX_CACHE")}.cachix.org`,
  ]);
  return infos.filter((info) => !served.has(hash(info)));
}
function field(info: NarInfo, name: string): string {
  const value = info.fields.get(name);
  if (value === undefined) throw new Error(`${info.file} has no ${name}`);
  return value;
}
function references(info: NarInfo): string[] {
  return (info.fields.get("References") ?? "").split(" ").filter(Boolean);
}
// Nix verifies this fingerprint against the narinfo's signature.
function fingerprint(info: NarInfo): string {
  return [
    "1",
    field(info, "StorePath"),
    field(info, "NarHash"),
    field(info, "NarSize"),
    references(info)
      .map((reference) => `/nix/store/${reference}`)
      .join(","),
  ].join(";");
}

// Namespace's pinned nixcache proxy stores what it receives in the workspace's
// Nix cache, with the runner's own Namespace identity.
async function pushNamespace(
  directory: string,
  infos: readonly NarInfo[],
  sign: (message: string) => string,
): Promise<void> {
  const port = 18765;
  // The proxy listens only on the runner's loopback.
  const url = new URL(`http://127.0.0.1:${port}/`);
  const proxy = spawn(
    required("SIGN_NIXCACHE"),
    [
      "-foreground",
      "-listen",
      `127.0.0.1:${port}`,
      "-cache_dir",
      join(work, "nixcache"),
      "-cache-upstream=persist",
    ],
    { stdio: "inherit" },
  );
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        if ((await fetch(new URL("nix-cache-info", url))).ok) break;
      } catch {
        /* Not listening yet. */
      }
      if (attempt > 150) throw new Error("nixcache did not become ready");
      await delay(100);
    }
    const put = async (
      path: string,
      body: string | Readonly<Buffer>,
      type: string,
    ) => {
      const response = await fetch(new URL(path, url), {
        method: "PUT",
        headers: { "Content-Type": type },
        body: typeof body === "string" ? body : Uint8Array.from(body),
      });
      if (!response.ok)
        throw new Error(
          `Nix cache upload of ${path} failed (${response.status})`,
        );
    };
    for (const info of infos) {
      const nar = field(info, "URL");
      await put(
        nar,
        readFileSync(join(directory, nar)),
        "application/x-nix-nar",
      );
      await put(
        info.file,
        `${info.text.trimEnd()}\nSig: ${sign(fingerprint(info))}\n`,
        "text/x-nix-narinfo",
      );
    }
  } finally {
    proxy.kill("SIGTERM");
  }
}

// Cachix signs uploads with its own key, so the narinfo carries no signature.
// This follows the multipart upload that `cachix push` uses.
async function pushCachix(
  directory: string,
  infos: readonly NarInfo[],
): Promise<void> {
  const token = await reveal(
    "namespace-cachix",
    required("CACHIX_VAULT_OBJECT"),
  );
  const api = `https://app.cachix.org/api/v1/cache/${required("CACHIX_CACHE")}`;
  const call = async (path: string, body?: unknown): Promise<unknown> => {
    const response = await fetch(`${api}/${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok)
      throw new Error(
        `Cachix ${path.split("?")[0]} failed (${response.status})`,
      );
    const text = await response.text();
    return text === "" ? undefined : JSON.parse(text);
  };
  const chunk = 32 * 1024 * 1024;
  for (const info of infos) {
    const nar = field(info, "URL");
    const compression = field(info, "Compression");
    if (compression !== "xz") throw new Error(`${nar} is not xz`);
    const body = readFileSync(join(directory, nar));
    // Cachix's multipart API documents these response fields.
    const { narId, uploadId } = (await call(
      "multipart-nar?compression=xz",
    )) as { narId: string; uploadId: string };
    const query = `uploadId=${encodeURIComponent(uploadId)}`;
    const parts: { partNumber: number; eTag: string }[] = [];
    for (let offset = 0, partNumber = 1; offset < body.length; partNumber++) {
      const part = body.subarray(offset, offset + chunk);
      offset += part.length;
      const contentMD5 = createHash("md5").update(part).digest("base64");
      // Cachix's multipart API documents this response field.
      const { uploadUrl } = (await call(
        `multipart-nar/${narId}?${query}&partNumber=${partNumber}`,
        { contentMD5 },
      )) as { uploadUrl: string };
      const response = await fetch(uploadUrl, {
        method: "PUT",
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-MD5": contentMD5,
        },
        body: new Uint8Array(part),
      });
      const eTag = response.headers.get("etag");
      if (!response.ok || eTag === null)
        throw new Error(`Cachix part upload failed (${response.status})`);
      parts.push({ partNumber, eTag });
    }
    const storePath = field(info, "StorePath").slice("/nix/store/".length);
    const deriver = info.fields.get("Deriver");
    await call(`multipart-nar/${narId}/complete?${query}`, {
      parts,
      narInfoCreate: {
        cStoreHash: storePath.slice(0, 32),
        cStoreSuffix: storePath.slice(33),
        cNarHash: field(info, "NarHash"),
        cNarSize: Number(field(info, "NarSize")),
        cFileHash: createHash("sha256").update(body).digest("hex"),
        cFileSize: statSync(join(directory, nar)).size,
        cReferences: references(info),
        cDeriver: deriver ?? "unknown-deriver",
        cSig: null,
        cCa: info.fields.get("CA") ?? null,
      },
    });
  }
}

// Build's code job leaves what the Push jobs push under push/: npm/<file>.tgz
// and vcr/<daemon>.image. Copy each into the signed namespace, which only
// Sign writes, under <repository>/push/<commit>/, and pass the Push jobs each
// file's SHA-256 as a job output; they check every download against it.
function handOff(): void {
  const directory = join(unsigned, "push");
  const hashes: Record<string, string> = {};
  for (const kind of ["npm", "vcr"])
    for (const name of files(join(directory, kind))) {
      const file = join(directory, kind, name);
      hashes[`${kind}/${name}`] = createHash("sha256")
        .update(readFileSync(file))
        .digest("hex");
      nscRun([
        "artifact",
        "upload",
        file,
        `${pushPrefix()}/${kind}/${name}`,
        "--namespace",
        "signed",
        "--expires_in",
        "168h",
      ]);
    }
  if (Object.keys(hashes).length === 0) return;
  appendFileSync(required("GITHUB_OUTPUT"), `push=${JSON.stringify(hashes)}\n`);
  console.log(`Handed ${Object.keys(hashes).join(", ")} to the Push jobs.`);
}
function pushPrefix(): string {
  const name = required("GITHUB_REPOSITORY").split("/")[1] ?? "";
  const sha = required("GITHUB_SHA");
  if (!/^[\w.-]+$/.test(name) || !/^[0-9a-f]{40}$/.test(sha))
    throw new Error("Invalid GITHUB_REPOSITORY or GITHUB_SHA");
  return `${name}/push/${sha}`;
}

try {
  const path = archivePath(env);
  const archive = join(work, "unsigned.archive");
  nscRun(["artifact", "download", path, archive, "--namespace", "unsigned"]);
  readArchive(archive, unsigned, required("ARCHIVE_SHA256"));
  const nix = join(unsigned, "nix");
  const infos = await unpublished(narinfos(nix));
  const turbo = files(join(unsigned, "turbo")).length > 0;
  const report = existsSync(join(unsigned, "report.json"));
  let sign: ((message: string) => string) | undefined;
  if (report || turbo || (provider === "namespace" && infos.length > 0)) {
    if (publicKey === "") throw new Error("Missing NIX_CACHE_PUBLIC_KEY");
    sign = keySigner(
      await reveal(
        "namespace-nix-signing",
        required("NIX_CACHE_SIGNING_SECRET"),
      ),
      publicKey,
    );
  }
  const artifacts = sign === undefined ? 0 : await pushTurbo(sign);
  if (infos.length > 0) {
    if (provider === "namespace" && sign !== undefined)
      await pushNamespace(nix, infos, sign);
    else if (provider === "cachix") await pushCachix(nix, infos);
    else throw new Error(`Unknown NIX_CACHE_PROVIDER ${provider}`);
  }
  console.log(
    `Pushed ${artifacts} Turbo artifacts and ${infos.length} Nix paths to ${provider}.`,
  );
  handOff();
  if (sign !== undefined) signList(sign);
} finally {
  rmSync(work, { recursive: true, force: true });
}
