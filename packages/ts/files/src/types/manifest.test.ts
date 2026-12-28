import { expect, it } from "vitest";
import { parseManifest, validName } from "./manifest.ts";

it("reads each entry's name, mode and source, and nothing else", () => {
  const text = JSON.stringify([
    { name: "a.txt", mode: "copy", source: "/store/a", extra: true },
    { name: "rules", mode: "seed", source: "/store/rules" },
  ]);
  expect(parseManifest(text, "/store/manifest.json")).toEqual([
    { name: "a.txt", mode: "copy", source: "/store/a" },
    { name: "rules", mode: "seed", source: "/store/rules" },
  ]);
});

it("names the manifest that is not JSON or not a list", () => {
  expect(() => parseManifest("{", "/m.json")).toThrow(
    /^Cannot read the managed-file manifest \/m\.json: /u,
  );
  expect(() => parseManifest("{}", "/m.json")).toThrow(
    "/m.json is not a list of managed files",
  );
});

it.each([
  null,
  "a.txt",
  { name: "a.txt", mode: "copy" },
  { name: "a.txt", mode: "link", source: "/store/a" },
  { name: 1, mode: "copy", source: "/store/a" },
  { name: "a.txt", mode: "seed", source: 1 },
])("refuses the entry %j", (entry) => {
  expect(() => parseManifest(JSON.stringify([entry]), "/m.json")).toThrow(
    `Invalid file entry in /m.json: ${JSON.stringify(entry)}`,
  );
});

it.each(["a", "a/b.txt", ".github/workflows/check.yaml", "a..b", "..a"])(
  "accepts the managed path %j",
  (name) => {
    expect(validName(name)).toBe(true);
  },
);

it.each(["", "/abs", "a/../b", "./a", "a//b", "a/", "..", "a\nb"])(
  "refuses the managed path %j",
  (name) => {
    expect(validName(name)).toBe(false);
  },
);
