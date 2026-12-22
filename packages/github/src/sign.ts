// Main's Sign job: sign and push what a code job built. It fetches the code
// job's unsigned file from the runner provider's unsigned area and checks it
// against the SHA-256 the code job passed as a job output. It then reveals
// the cache signing key with the job's GitHub OIDC token, signs the Turbo
// artifacts and Nix narinfos, and pushes them to the Turbo cache and to
// Cachix or the Namespace Nix cache. In Build it also copies what the Push
// jobs push into the signed area and passes them each file's SHA-256 as a
// job output. Finally it signs the code job's report of the pnpm, Turbo, Go
// and uv entries it used into the repository's cache list, which the volume
// check trusts. It runs with a pinned Node and never checks out or runs
// repository code, so it imports only Node built-ins and this package.
import { createHash } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import {
  downloadList,
  field,
  fingerprint,
  keySigner,
  listPath,
  narinfos,
  type NarInfo,
  parseReport,
  published,
  pushCachix,
  pushTurbo,
  updateList,
} from "#cache.ts";
import type { Runner } from "#index.ts";
import { namespace } from "#namespace.ts";

// The unsigned file: everything a code job hands its Sign job, in one blob.
// Any branch can write the unsigned area, so Sign trusts the file only if
// its SHA-256 matches the one the code job passed as a job output, and each
// item only if it matches the list inside.
// A header line, then for each item its name's length, its size, its name and
// its bytes. The first item is the list: each other item's name and SHA-256.
const magic = Buffer.from("quantile_factory_unsigned_1\n");
const listName = "list.json";
const itemName = /^(?!.*(?:^|\/)\.\.?(?:\/|$))[\w@+.=-]+(?:\/[\w@+.=-]+)*$/;

export function sha256(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}
function fileSha256(path: string): string {
  const hash = createHash("sha256");
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.alloc(1 << 20);
    for (;;) {
      const count = readSync(fd, buffer, 0, buffer.length, null);
      if (count === 0) break;
      hash.update(buffer.subarray(0, count));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

/** `<repository name>/<run id>` in the unsigned area. */
function unsignedPath(env: NodeJS.ProcessEnv): string {
  const name = (env.GITHUB_REPOSITORY ?? "").split("/")[1] ?? "";
  const run = env.GITHUB_RUN_ID ?? "";
  if (!/^[\w.-]+$/.test(name) || !/^[0-9]+$/.test(run))
    throw new Error("Missing GITHUB_REPOSITORY or GITHUB_RUN_ID");
  return `${name}/${run}`;
}

function files(directory: string, base = directory): string[] {
  return readdirSync(directory, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .flatMap((entry) => {
      const path = join(directory, entry.name);
      return entry.isDirectory()
        ? files(path, base)
        : [relative(base, path).split(sep).join("/")];
    });
}
function writeItem(fd: number, name: string, data: Buffer): void {
  if (!itemName.test(name)) throw new Error(`Invalid unsigned item ${name}`);
  const encoded = Buffer.from(name);
  const header = Buffer.alloc(12);
  header.writeUInt32BE(encoded.length, 0);
  header.writeUInt32BE(Math.floor(data.length / 2 ** 32), 4);
  header.writeUInt32BE(data.length % 2 ** 32, 8);
  writeSync(fd, header);
  writeSync(fd, encoded);
  writeSync(fd, data);
}

/** Pack every file under `directory` into `path`; returns its SHA-256. */
export function pack(directory: string, path: string): string {
  const names = files(directory);
  const list: Record<string, string> = {};
  for (const name of names) list[name] = fileSha256(join(directory, name));
  const fd = openSync(path, "w", 0o600);
  try {
    writeSync(fd, magic);
    writeItem(fd, listName, Buffer.from(JSON.stringify(list)));
    for (const name of names)
      writeItem(fd, name, readFileSync(join(directory, name)));
  } finally {
    closeSync(fd);
  }
  return fileSha256(path);
}

/**
 * Unpack `path` into `directory` if its SHA-256 is `expected` and every item
 * matches the list inside it; returns the items' names.
 */
export function unpack(
  path: string,
  directory: string,
  expected: string,
): string[] {
  if (!/^[0-9a-f]{64}$/.test(expected))
    throw new Error("Expected the unsigned file's SHA-256");
  if (fileSha256(path) !== expected)
    throw new Error(
      "The unsigned file does not match the SHA-256 the code job reported",
    );
  const fd = openSync(path, "r");
  // Fill `buffer`; returns false only at the end of the file.
  const fill = (buffer: Buffer, atEnd: boolean): boolean => {
    let offset = 0;
    while (offset < buffer.length) {
      const count = readSync(fd, buffer, offset, buffer.length - offset, null);
      if (count === 0) {
        if (atEnd && offset === 0) return false;
        throw new Error("Truncated unsigned file");
      }
      offset += count;
    }
    return true;
  };
  const read = (length: number): Buffer => {
    const buffer = Buffer.alloc(length);
    fill(buffer, false);
    return buffer;
  };
  const item = (): { name: string; data: Buffer } | undefined => {
    const header = Buffer.alloc(12);
    if (!fill(header, true)) return undefined;
    const name = read(header.readUInt32BE(0)).toString();
    const size = header.readUInt32BE(4) * 2 ** 32 + header.readUInt32BE(8);
    return { name, data: read(size) };
  };
  try {
    if (!read(magic.length).equals(magic))
      throw new Error("Not an unsigned file");
    const first = item();
    if (first?.name !== listName)
      throw new Error("The unsigned file has no list");
    // The list maps names to hashes; each is checked below.
    const list = JSON.parse(first.data.toString()) as Record<string, unknown>;
    const names: string[] = [];
    for (let next = item(); next !== undefined; next = item()) {
      const { name, data } = next;
      if (
        !itemName.test(name) ||
        names.includes(name) ||
        list[name] !== sha256(data)
      )
        throw new Error(`Unsigned item ${name} does not match its list`);
      const target = join(directory, name);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, data, { flag: "wx" });
      names.push(name);
    }
    if (names.length !== Object.keys(list).length)
      throw new Error("The unsigned file is missing items its list names");
    return names;
  } finally {
    closeSync(fd);
  }
}

/**
 * Pack `directory` and upload it to the unsigned area for this run's Sign
 * job; returns its SHA-256.
 */
export function writeUnsigned(
  runner: Runner,
  env: NodeJS.ProcessEnv,
  directory: string,
  work: string,
): string {
  const file = join(work, "unsigned");
  const sha256 = pack(directory, file);
  runner.upload("unsigned", unsignedPath(env), file, "24h");
  return sha256;
}
/**
 * Download this run's unsigned file and unpack it into `directory` if it
 * matches `expected`.
 */
export function readUnsigned(
  runner: Runner,
  env: NodeJS.ProcessEnv,
  directory: string,
  expected: string,
  work: string,
): string[] {
  const file = join(work, "unsigned");
  if (!runner.download("unsigned", unsignedPath(env), file))
    throw new Error("The code job left no unsigned file");
  return unpack(file, directory, expected);
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name] ?? "";
  if (value === "") throw new Error(`Missing ${name}`);
  return value;
}
function names(directory: string): string[] {
  return existsSync(directory) ? readdirSync(directory).sort() : [];
}

// Main's report replaces the pnpm rows and this workflow's section of the
// signed list. Sign jobs run one at a time, so none loses another's update.
function signList(
  runner: Runner,
  env: NodeJS.ProcessEnv,
  unsigned: string,
  work: string,
  signer: (message: string) => string,
): void {
  const report = join(unsigned, "report.json");
  if (!existsSync(report)) return;
  const repository = required(env, "GITHUB_REPOSITORY");
  const publicKey = required(env, "QUANTILE_FACTORY_PUBLIC_KEY");
  const workflow = /\/\.github\/workflows\/([\w.-]+)\.ya?ml@/.exec(
    required(env, "GITHUB_WORKFLOW_REF"),
  )?.[1];
  if (workflow === undefined) throw new Error("Invalid GITHUB_WORKFLOW_REF");
  const file = join(work, "cache.json");
  writeFileSync(
    file,
    updateList(
      downloadList(runner, repository, publicKey),
      repository,
      workflow,
      parseReport(readFileSync(report, "utf8")),
      signer,
    ),
  );
  runner.upload("signed", listPath(repository), file);
  console.log(`Signed the ${workflow} section of the cache list.`);
}

// Build's code job leaves what the Push jobs push under push/: npm/<file>.tgz
// and vcr/<daemon>.image. Copy each into the signed area, which only Sign
// writes, under <repository>/push/<commit>/, and pass the Push jobs each
// file's SHA-256 as a job output; they check every download against it.
function signPush(
  runner: Runner,
  env: NodeJS.ProcessEnv,
  unsigned: string,
): void {
  const directory = join(unsigned, "push");
  const hashes: Record<string, string> = {};
  for (const kind of ["npm", "vcr"])
    for (const name of names(join(directory, kind))) {
      const file = join(directory, kind, name);
      hashes[`${kind}/${name}`] = sha256(readFileSync(file));
      runner.upload("signed", `${pushPath(env)}/${kind}/${name}`, file, "168h");
    }
  if (Object.keys(hashes).length === 0) return;
  appendFileSync(
    required(env, "GITHUB_OUTPUT"),
    `push=${JSON.stringify(hashes)}\n`,
  );
  console.log(`Handed ${Object.keys(hashes).join(", ")} to the Push jobs.`);
}
/** `<repository name>/push/<commit>` in the signed area. */
export function pushPath(env: NodeJS.ProcessEnv): string {
  const name = required(env, "GITHUB_REPOSITORY").split("/")[1] ?? "";
  const sha = required(env, "GITHUB_SHA");
  if (!/^[\w.-]+$/.test(name) || !/^[0-9a-f]{40}$/.test(sha))
    throw new Error("Invalid GITHUB_REPOSITORY or GITHUB_SHA");
  return `${name}/push/${sha}`;
}

// The code job leaves out paths that cache.nixos.org or Cachix already
// serve, but any branch can write the unsigned area, so check again.
async function unpublished(
  env: NodeJS.ProcessEnv,
  infos: readonly NarInfo[],
): Promise<NarInfo[]> {
  const hash = (info: NarInfo) =>
    field(info, "StorePath").slice("/nix/store/".length, 43);
  const served = await published(infos.map(hash), [
    "https://cache.nixos.org",
    `https://${required(env, "QUANTILE_FACTORY_CACHIX_CACHE")}.cachix.org`,
  ]);
  return infos.filter((info) => !served.has(hash(info)));
}

/** The Sign job. */
export async function sign(
  runner: Runner,
  env: NodeJS.ProcessEnv,
  work: string,
): Promise<void> {
  const provider = required(env, "QUANTILE_FACTORY_NIX_CACHE");
  const publicKey = (env.QUANTILE_FACTORY_PUBLIC_KEY ?? "").trim();
  const unsigned = join(work, "unpacked");
  readUnsigned(
    runner,
    env,
    unsigned,
    required(env, "QUANTILE_FACTORY_UNSIGNED_SHA256"),
    work,
  );
  const nix = join(unsigned, "nix");
  const infos = await unpublished(env, narinfos(nix));
  const turbo = join(unsigned, "turbo");
  const report = existsSync(join(unsigned, "report.json"));
  let signer: ((message: string) => string) | undefined;
  if (
    report ||
    names(turbo).length > 0 ||
    (provider === "namespace" && infos.length > 0)
  ) {
    if (publicKey === "")
      throw new Error("Missing QUANTILE_FACTORY_PUBLIC_KEY");
    const key = (await runner.login("namespace-nix-signing")).reveal(
      required(env, "QUANTILE_FACTORY_SIGNING_VAULT_OBJECT"),
    );
    signer = keySigner(key, publicKey);
  }
  const artifacts =
    signer === undefined || names(turbo).length === 0
      ? 0
      : await pushTurbo(turbo, runner.turbo("1h"), signer);
  if (infos.length > 0) {
    if (provider === "namespace" && signer !== undefined) {
      const sign = signer;
      await runner.pushNix(
        nix,
        infos.map((info) => ({
          nar: field(info, "URL"),
          narinfo: info.file,
          text: `${info.text.trimEnd()}\nSig: ${sign(fingerprint(info))}\n`,
        })),
      );
    } else if (provider === "cachix")
      await pushCachix(
        nix,
        infos,
        required(env, "QUANTILE_FACTORY_CACHIX_CACHE"),
        (await runner.login("namespace-cachix")).reveal(
          required(env, "QUANTILE_FACTORY_CACHIX_VAULT_OBJECT"),
        ),
      );
    else throw new Error(`Unknown QUANTILE_FACTORY_NIX_CACHE ${provider}`);
  }
  console.log(
    `Pushed ${artifacts} Turbo artifacts and ${infos.length} Nix paths to ${provider}.`,
  );
  signPush(runner, env, unsigned);
  if (signer !== undefined) signList(runner, env, unsigned, work, signer);
}

if (import.meta.main) {
  const work = mkdtempSync(join(required(process.env, "RUNNER_TEMP"), "sign-"));
  try {
    await sign(namespace(process.env, work), process.env, work);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
