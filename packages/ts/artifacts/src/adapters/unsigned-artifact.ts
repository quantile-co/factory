// The unsigned file: everything a job that runs repository code leaves its
// Sign job, in one blob in the unsigned area. Any branch can write that
// area, so Sign trusts the file only if its SHA-256 matches the one the job
// passed as a job output, and each item only if it matches the list inside.
// A header line, then for each item its name's length, its size, its name and
// its bytes. The first item is the list: each other item's name and SHA-256.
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
import type { ArtifactStore } from "../services/artifact-store.ts";
import { unsignedKey } from "../types/artifact-key.ts";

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

/** Fill `buffer` from `fd`; returns false only at the end of the file. */
function fill(fd: number, buffer: Buffer, atEnd: boolean): boolean {
  let offset = 0;
  while (offset < buffer.length) {
    const count = readSync(fd, buffer, offset, buffer.length - offset, null);
    if (count === 0 && atEnd && offset === 0) return false;
    if (count === 0) throw new Error("Truncated unsigned file");
    offset += count;
  }
  return true;
}

function read(fd: number, length: number): Buffer {
  const buffer = Buffer.alloc(length);
  fill(fd, buffer, false);
  return buffer;
}

/** The next item in `fd`, or undefined at the end of the file. */
function item(fd: number): { name: string; data: Buffer } | undefined {
  const header = Buffer.alloc(12);
  if (!fill(fd, header, true)) return undefined;
  const name = read(fd, header.readUInt32BE(0)).toString();
  const size = header.readUInt32BE(4) * 2 ** 32 + header.readUInt32BE(8);
  return { name, data: read(fd, size) };
}

/** Write the items left in `fd` into `directory`, each checked against `list`. */
function unpackItems(
  fd: number,
  directory: string,
  list: Readonly<Record<string, unknown>>,
): string[] {
  const names: string[] = [];
  for (let next = item(fd); next !== undefined; next = item(fd)) {
    const { name, data } = next;
    const listed = itemName.test(name) && list[name] === sha256(data);
    if (!listed || names.includes(name))
      throw new Error(`Unsigned item ${name} does not match its list`);
    const target = join(directory, name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, data, { flag: "wx" });
    names.push(name);
  }
  return names;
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
      "The unsigned file does not match the SHA-256 its job reported",
    );
  const fd = openSync(path, "r");
  try {
    if (!read(fd, magic.length).equals(magic))
      throw new Error("Not an unsigned file");
    const first = item(fd);
    if (first?.name !== listName)
      throw new Error("The unsigned file has no list");
    // The list maps names to hashes; unpackItems checks each.
    const list = JSON.parse(first.data.toString()) as Record<string, unknown>;
    const names = unpackItems(fd, directory, list);
    if (names.length !== Object.keys(list).length)
      throw new Error("The unsigned file is missing items its list names");
    return names;
  } finally {
    closeSync(fd);
  }
}

/**
 * Pack `directory` and upload it to the unsigned area as `run`'s unsigned
 * file; returns its SHA-256 for the job output.
 */
export function writeUnsigned(
  store: ArtifactStore,
  repository: string,
  run: string,
  directory: string,
  work: string,
): string {
  const file = join(work, "unsigned");
  const sha256 = pack(directory, file);
  store.upload("unsigned", unsignedKey(repository, run), file, "24h");
  return sha256;
}
/** A run's unsigned file, with the SHA-256 its job passed as a job output. */
export interface UnsignedFile {
  /** `owner/name`. */
  readonly repository: string;
  readonly run: string;
  readonly sha256: string;
}

/**
 * Download `unsigned` and unpack it into `directory` if it matches its
 * SHA-256; returns the items' names.
 */
export function readUnsigned(
  store: ArtifactStore,
  unsigned: UnsignedFile,
  directory: string,
  work: string,
): string[] {
  const file = join(work, "unsigned");
  if (
    !store.download(
      "unsigned",
      unsignedKey(unsigned.repository, unsigned.run),
      file,
    )
  )
    throw new Error("The job left no unsigned file");
  return unpack(file, directory, unsigned.sha256);
}
