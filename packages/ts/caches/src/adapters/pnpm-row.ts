// pnpm's index rows: msgpackr records, read into plain values and hashed in
// a canonical form, so main's list names a row by what it says.
import { sha256 } from "./node-volume.ts";

type ReadNumber = (view: DataView, offset: number) => number | bigint;

// msgpack type bytes that hold one number: its width, and how to read it.
const numbers = new Map<number, readonly [number, ReadNumber]>([
  [0xca, [4, (view, offset) => view.getFloat32(offset)]],
  [0xcb, [8, (view, offset) => view.getFloat64(offset)]],
  [0xcc, [1, (view, offset) => view.getUint8(offset)]],
  [0xcd, [2, (view, offset) => view.getUint16(offset)]],
  [0xce, [4, (view, offset) => view.getUint32(offset)]],
  [0xcf, [8, (view, offset) => view.getBigUint64(offset)]],
  [0xd0, [1, (view, offset) => view.getInt8(offset)]],
  [0xd1, [2, (view, offset) => view.getInt16(offset)]],
  [0xd2, [4, (view, offset) => view.getInt32(offset)]],
  [0xd3, [8, (view, offset) => view.getBigInt64(offset)]],
]);

// msgpack type bytes that hold a length of 1, 2 or 4 bytes, then that many
// bytes, items or pairs.
const sized = new Map<
  number,
  readonly [1 | 2 | 4, "bin" | "text" | "items" | "map"]
>([
  [0xc4, [1, "bin"]],
  [0xc5, [2, "bin"]],
  [0xc6, [4, "bin"]],
  [0xd9, [1, "text"]],
  [0xda, [2, "text"]],
  [0xdb, [4, "text"]],
  [0xdc, [2, "items"]],
  [0xdd, [4, "items"]],
  [0xde, [2, "map"]],
  [0xdf, [4, "map"]],
]);

const constants = new Map<number, boolean | null>([
  [0xc0, null],
  [0xc2, false],
  [0xc3, true],
]);

// pnpm's index rows are msgpackr records. This reads one into plain values.
class RowReader {
  readonly #data: Readonly<Uint8Array>;
  readonly #view: DataView;
  readonly #records = new Map<number, readonly string[]>();
  #at = 0;

  constructor(data: Readonly<Uint8Array>) {
    this.#data = data;
    this.#view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }

  /** Whether every byte was read. */
  get done(): boolean {
    return this.#at === this.#data.length;
  }

  read(): unknown {
    const byte = this.#take(1)[0] ?? 0;
    if (byte < 0x40) return byte;
    // msgpackr uses 0x40 to 0x7f for record references.
    if (byte < 0x80) return this.#instance(byte);
    if (byte < 0x90) return this.#map(byte & 0x0f);
    if (byte < 0xa0) return this.#items(byte & 0x0f);
    if (byte < 0xc0) return this.#text(byte & 0x1f);
    if (byte >= 0xe0) return byte - 0x100;
    if (constants.has(byte)) return constants.get(byte);
    const number = numbers.get(byte);
    if (number !== undefined) return this.#number(...number);
    const container = sized.get(byte);
    if (container !== undefined) return this.#sized(...container);
    if (byte === 0xd4) return this.#define();
    throw new Error(`Unsupported msgpack byte ${byte}`);
  }

  #take(length: number): Uint8Array {
    if (this.#at + length > this.#data.length)
      throw new Error("Truncated pnpm row");
    const value = this.#data.subarray(this.#at, this.#at + length);
    this.#at += length;
    return value;
  }

  #number(width: number, read: ReadNumber): number | string {
    this.#take(width);
    const value = read(this.#view, this.#at - width);
    if (typeof value === "number") return value;
    return value >= BigInt(Number.MIN_SAFE_INTEGER) &&
      value <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(value)
      : `${value}n`;
  }

  #sized(width: 1 | 2 | 4, kind: "bin" | "text" | "items" | "map"): unknown {
    this.#take(width);
    const offset = this.#at - width;
    const length =
      width === 1
        ? this.#view.getUint8(offset)
        : width === 2
          ? this.#view.getUint16(offset)
          : this.#view.getUint32(offset);
    switch (kind) {
      case "bin":
        return { bin: Buffer.from(this.#take(length)) };
      case "text":
        return this.#text(length);
      case "items":
        return this.#items(length);
      case "map":
        return this.#map(length);
    }
  }

  #text(length: number): string {
    return Buffer.from(this.#take(length)).toString("utf8");
  }

  #items(count: number): unknown[] {
    return Array.from({ length: count }, () => this.read());
  }

  #map(count: number): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    for (let i = 0; i < count; i++) {
      const key = this.read();
      if (typeof key !== "string") throw new Error("Non-string map key");
      result[key] = this.read();
    }
    return result;
  }

  #instance(id: number): Record<string, unknown> {
    const keys = this.#records.get(id);
    if (keys === undefined) throw new Error(`Undefined record ${id}`);
    return Object.fromEntries(keys.map((key) => [key, this.read()]));
  }

  // A record definition: its ID, its keys, then its first instance.
  #define(): Record<string, unknown> {
    const [type, id] = this.#take(2);
    if (type !== 0x72 || id === undefined || id < 0x40 || id >= 0x80)
      throw new Error("Unsupported msgpack extension");
    const keys = this.read();
    if (!Array.isArray(keys) || keys.some((key) => typeof key !== "string"))
      throw new Error("Invalid record definition");
    // The check above found only strings.
    this.#records.set(id, keys as string[]);
    return this.#instance(id);
  }
}

function decodeRow(data: Readonly<Uint8Array>): unknown {
  const reader = new RowReader(data);
  const value = reader.read();
  if (!reader.done) throw new Error("Trailing bytes in pnpm row");
  return value;
}
// pnpm rewrites checkedAt when it rechecks a package, and msgpackr's record
// layout depends on write order, so the list hashes neither.
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Uint8Array)
    return { bin: Buffer.from(value).toString("base64") };
  // Decoded maps and records are plain objects; arrays and bytes are handled above.
  const object = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(object)
      .filter((key) => key !== "checkedAt")
      .sort()
      .map((key) => [key, canonical(object[key])]),
  );
}
/** SHA-256 of an index row's canonical form, or undefined if it won't decode. */
export function rowHash(data: Readonly<Uint8Array>): string | undefined {
  try {
    return sha256(JSON.stringify(canonical(decodeRow(data))));
  } catch {
    return undefined;
  }
}
