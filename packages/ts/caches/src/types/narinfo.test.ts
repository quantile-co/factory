import * as hegel from "@hegeldev/hegel";
import * as gs from "@hegeldev/hegel/generators";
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

it("puts every path after its references, whatever order they arrive in", () => {
  hegel.test((tc) => {
    const count = tc.draw(gs.integers({ minValue: 1, maxValue: 8 }), "count");
    const names = Array.from(
      { length: count },
      (_, index) => `${String(index).repeat(32)}-path`,
    );
    // A path refers only to paths before it in `names`, so there is no cycle.
    const infos = names.map((name, index) =>
      narinfo(
        name,
        ...tc.draw(gs.subsequences(names.slice(0, index)), `needs ${index}`),
      ),
    );
    const ordered = referencesFirst(tc.draw(gs.permutations(infos), "infos"));
    expect(new Set(ordered)).toEqual(new Set(infos));
    expect(ordered).toHaveLength(infos.length);
    for (const [position, info] of ordered.entries())
      for (const reference of references(info))
        expect(
          ordered.findIndex((other) =>
            field(other, "StorePath").endsWith(reference),
          ),
        ).toBeLessThan(position);
  });
});

it("fingerprints the path, its NAR and its references as Nix does", () => {
  expect(fingerprint(narinfo(program, library))).toBe(
    `1;/nix/store/${program};sha256:b;96;/nix/store/${library}`,
  );
});
