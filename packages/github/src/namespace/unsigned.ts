// The unsigned archive: what main's code job built, handed to its Sign job
// through Namespace's `unsigned` artifact namespace. Any branch can write that
// namespace, so Sign trusts an archive only if its SHA-256 matches the one the
// code job passed as a job output, and each item only if it matches the list
// inside. Sign runs this file with a pinned Node, so it imports only Node
// built-ins.
import { createHash } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join, relative, sep } from "node:path";

// A header line, then for each item its name's length, its size, its name and
// its bytes. The first item is the list: each other item's name and SHA-256.
const magic = Buffer.from("factory-unsigned-1\n");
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

/** `<repository name>/<run id>.archive`, from the job's GitHub variables. */
export function archivePath(env: NodeJS.ProcessEnv): string {
  const name = (env.GITHUB_REPOSITORY ?? "").split("/")[1] ?? "";
  const run = env.GITHUB_RUN_ID ?? "";
  if (!/^[\w.-]+$/.test(name) || !/^[0-9]+$/.test(run))
    throw new Error("Missing GITHUB_REPOSITORY or GITHUB_RUN_ID");
  return `${name}/${run}.archive`;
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
  if (!itemName.test(name)) throw new Error(`Invalid archive item ${name}`);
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
export function writeArchive(directory: string, path: string): string {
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
export function readArchive(
  path: string,
  directory: string,
  expected: string,
): string[] {
  if (!/^[0-9a-f]{64}$/.test(expected))
    throw new Error("Expected the archive's SHA-256");
  if (fileSha256(path) !== expected)
    throw new Error("The archive does not match the SHA-256 All reported");
  const fd = openSync(path, "r");
  // Fill `buffer`; returns false only at the end of the archive.
  const fill = (buffer: Buffer, atEnd: boolean): boolean => {
    let offset = 0;
    while (offset < buffer.length) {
      const count = readSync(fd, buffer, offset, buffer.length - offset, null);
      if (count === 0) {
        if (atEnd && offset === 0) return false;
        throw new Error("Truncated archive");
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
      throw new Error("Not an unsigned archive");
    const first = item();
    if (first?.name !== listName) throw new Error("The archive has no list");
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
        throw new Error(`Archive item ${name} does not match its list`);
      const target = join(directory, name);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, data, { flag: "wx" });
      names.push(name);
    }
    if (names.length !== Object.keys(list).length)
      throw new Error("The archive is missing items its list names");
    return names;
  } finally {
    closeSync(fd);
  }
}

/**
 * Store path hashes that any of `caches` already serves, so nobody uploads or
 * signs them again.
 */
export async function published(
  hashes: readonly string[],
  caches: readonly string[],
): Promise<Set<string>> {
  const result = new Set<string>();
  let next = 0;
  const worker = async () => {
    while (next < hashes.length) {
      const hash = hashes[next++];
      for (const cache of caches) {
        const response = await fetch(`${cache}/${hash}.narinfo`, {
          method: "HEAD",
        });
        if (response.ok) {
          result.add(hash);
          break;
        }
      }
    }
  };
  await Promise.all(Array.from({ length: 32 }, worker));
  return result;
}
