import { expect, it } from "vitest";
import {
  field,
  fingerprint,
  parseNarinfo,
  references,
  referencesFirst,
  storeHash,
} from "./narinfo.ts";

const narinfo = (
  name: string,
  ...needs: string[]
): ReturnType<typeof parseNarinfo> =>
  parseNarinfo(
    `${name.slice(0, 32)}.narinfo`,
    `StorePath: /nix/store/${name}\nURL: nar/${name}.nar.xz\nNarHash: sha256:${name[0]}\nNarSize: 96\nReferences: ${needs.join(" ")}\n`,
  );
const library = `${"a".repeat(32)}-library`;
const program = `${"b".repeat(32)}-program`;

it("reads a narinfo's fields, references and store hash", () => {
  const info = narinfo(program, library, program);
  expect(field(info, "URL")).toBe(`nar/${program}.nar.xz`);
  expect(references(info)).toEqual([library, program]);
  expect(storeHash(info)).toBe("b".repeat(32));
  expect(references(narinfo(library))).toEqual([]);
  expect(() => field(info, "Deriver")).toThrow(
    `${"b".repeat(32)}.narinfo has no Deriver`,
  );
});

it("puts each path after the paths it refers to, even in a cycle", () => {
  const infos = [narinfo(program, library, program), narinfo(library)];
  expect(referencesFirst(infos).map(storeHash)).toEqual([
    "a".repeat(32),
    "b".repeat(32),
  ]);
  // A reference that is not in the list was built elsewhere.
  expect(referencesFirst([narinfo(program, library)])).toHaveLength(1);
});

it("fingerprints the path, its NAR and its references as Nix does", () => {
  expect(fingerprint(narinfo(program, library))).toBe(
    `1;/nix/store/${program};sha256:b;96;/nix/store/${library}`,
  );
});
