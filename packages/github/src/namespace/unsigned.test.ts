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
import { readArchive, sha256, writeArchive } from "#namespace/unsigned.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true });
});

// An archive of two items, plus the bytes and SHA-256 All would report.
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "factory-unsigned-"));
  roots.push(root);
  const source = join(root, "source");
  mkdirSync(join(source, "nix/nar"), { recursive: true });
  writeFileSync(join(source, "nix/nar/a.nar"), "nar bytes");
  writeFileSync(join(source, "turbo.tar.zst"), "turbo bytes");
  const archive = join(root, "unsigned.archive");
  const hash = writeArchive(source, archive);
  return { root, archive, hash, bytes: readFileSync(archive) };
}

// Rewrite the archive and return the SHA-256 a dishonest All would report.
function tamper(archive: string, bytes: Buffer): string {
  writeFileSync(archive, bytes);
  return sha256(bytes);
}

it("unpacks the archive whose SHA-256 the code job reported", () => {
  const { root, archive, hash } = fixture();
  const out = join(root, "out");
  expect(readArchive(archive, out, hash)).toEqual([
    "nix/nar/a.nar",
    "turbo.tar.zst",
  ]);
  expect(readFileSync(join(out, "nix/nar/a.nar"), "utf8")).toBe("nar bytes");
  expect(readFileSync(join(out, "turbo.tar.zst"), "utf8")).toBe("turbo bytes");
});

it("refuses an archive that a branch replaced after main uploaded it", () => {
  const { root, archive, hash, bytes } = fixture();
  tamper(
    archive,
    Buffer.from(
      bytes.toString("latin1").replace("nar bytes", "bad bytes"),
      "latin1",
    ),
  );
  expect(() => readArchive(archive, join(root, "out"), hash)).toThrow(
    "does not match the SHA-256",
  );
});

it("refuses items that don't match the list inside the archive", () => {
  const { root, archive, bytes } = fixture();
  const text = bytes.toString("latin1");
  // Same length, so only the hash check can catch it.
  const altered = tamper(
    archive,
    Buffer.from(text.replace("nar bytes", "bad bytes"), "latin1"),
  );
  expect(() => readArchive(archive, join(root, "altered"), altered)).toThrow(
    "nix/nar/a.nar does not match its list",
  );

  // An item the list doesn't name, appended after the others.
  const name = Buffer.from("extra");
  const header = Buffer.alloc(12);
  header.writeUInt32BE(name.length, 0);
  header.writeUInt32BE(1, 8);
  const extra = tamper(
    archive,
    Buffer.concat([bytes, header, name, Buffer.from("x")]),
  );
  expect(() => readArchive(archive, join(root, "extra"), extra)).toThrow(
    "extra does not match its list",
  );

  // A list naming an item the archive leaves out.
  const truncated = tamper(
    archive,
    bytes.subarray(0, text.lastIndexOf("turbo.tar.zst") - 12),
  );
  expect(() => readArchive(archive, join(root, "missing"), truncated)).toThrow(
    "missing items",
  );
});

it("refuses item names that would escape the output directory", () => {
  const { root } = fixture();
  const source = join(root, "escape");
  mkdirSync(source);
  writeFileSync(join(source, "a b"), "x");
  expect(() => writeArchive(source, join(root, "escape.archive"))).toThrow(
    "Invalid archive item a b",
  );
  const { archive, bytes } = fixture();
  const text = bytes.toString("latin1");
  // Rename the turbo.tar.zst item, not its list entry, to a same-length name
  // that climbs out.
  const escaped = tamper(
    archive,
    Buffer.concat([
      bytes.subarray(0, text.lastIndexOf("turbo.tar.zst")),
      Buffer.from("../../evil.zs"),
      bytes.subarray(text.lastIndexOf("turbo.tar.zst") + 13),
    ]),
  );
  expect(() => readArchive(archive, join(root, "out"), escaped)).toThrow(
    "../../evil.zs does not match its list",
  );
});
