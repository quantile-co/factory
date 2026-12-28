import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { pack, sha256, unpack } from "./unsigned-artifact.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true });
});

// An unsigned file of two items, plus the bytes and SHA-256 All would report.
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "factory-unsigned-"));
  roots.push(root);
  const source = join(root, "source");
  mkdirSync(join(source, "nix/nar"), { recursive: true });
  writeFileSync(join(source, "nix/nar/a.nar"), "nar bytes");
  writeFileSync(join(source, "turbo.tar.zst"), "turbo bytes");
  const file = join(root, "unsigned");
  const hash = pack(source, file);
  return { root, file, hash, bytes: readFileSync(file) };
}

// Rewrite the unsigned file and return the SHA-256 a dishonest All would report.
function tamper(file: string, bytes: Buffer): string {
  writeFileSync(file, bytes);
  return sha256(bytes);
}

it("unpacks the unsigned file whose SHA-256 its job reported", () => {
  const { root, file, hash } = fixture();
  const out = join(root, "out");
  expect(unpack(file, out, hash)).toEqual(["nix/nar/a.nar", "turbo.tar.zst"]);
  expect(readFileSync(join(out, "nix/nar/a.nar"), "utf8")).toBe("nar bytes");
  expect(readFileSync(join(out, "turbo.tar.zst"), "utf8")).toBe("turbo bytes");
});

it("refuses an unsigned file that a branch replaced after main uploaded it", () => {
  const { root, file, hash, bytes } = fixture();
  tamper(
    file,
    Buffer.from(
      bytes.toString("latin1").replace("nar bytes", "bad bytes"),
      "latin1",
    ),
  );
  expect(() => unpack(file, join(root, "out"), hash)).toThrow(
    "does not match the SHA-256",
  );
});

it("refuses items that don't match the list inside the unsigned file", () => {
  const { root, file, bytes } = fixture();
  const text = bytes.toString("latin1");
  // Same length, so only the hash check can catch it.
  const altered = tamper(
    file,
    Buffer.from(text.replace("nar bytes", "bad bytes"), "latin1"),
  );
  expect(() => unpack(file, join(root, "altered"), altered)).toThrow(
    "nix/nar/a.nar does not match its list",
  );

  // An item the list doesn't name, appended after the others.
  const name = Buffer.from("extra");
  const header = Buffer.alloc(12);
  header.writeUInt32BE(name.length, 0);
  header.writeUInt32BE(1, 8);
  const extra = tamper(
    file,
    Buffer.concat([bytes, header, name, Buffer.from("x")]),
  );
  expect(() => unpack(file, join(root, "extra"), extra)).toThrow(
    "extra does not match its list",
  );

  // A list naming an item the unsigned file leaves out.
  const truncated = tamper(
    file,
    bytes.subarray(0, text.lastIndexOf("turbo.tar.zst") - 12),
  );
  expect(() => unpack(file, join(root, "missing"), truncated)).toThrow(
    "missing items",
  );
});

it("refuses item names that would escape the output directory", () => {
  const { root } = fixture();
  const source = join(root, "escape");
  mkdirSync(source);
  writeFileSync(join(source, "a b"), "x");
  expect(() => pack(source, join(root, "escape.unsigned"))).toThrow(
    "Invalid unsigned item a b",
  );
  const { file, bytes } = fixture();
  const text = bytes.toString("latin1");
  // Rename the turbo.tar.zst item, not its list entry, to a same-length name
  // that climbs out.
  const escaped = tamper(
    file,
    Buffer.concat([
      bytes.subarray(0, text.lastIndexOf("turbo.tar.zst")),
      Buffer.from("../../evil.zs"),
      bytes.subarray(text.lastIndexOf("turbo.tar.zst") + 13),
    ]),
  );
  expect(() => unpack(file, join(root, "out"), escaped)).toThrow(
    "../../evil.zs does not match its list",
  );
});
