import { expect, it } from "vitest";
import { parsePushables, tarballName } from "./pushable.ts";

const sha256 = "a".repeat(64);

it("names a tarball by the package's short name and version", () => {
  expect(tarballName("@quantile-co/factory-cli", "1.2.3")).toBe(
    "factory-cli-1.2.3.tgz",
  );
  expect(tarballName("plain", "0.1.0")).toBe("plain-0.1.0.tgz");
});

it("reads only the files Sign passed for this Push job", () => {
  const output = JSON.stringify({
    "npm/factory-cli-1.2.3.tgz": sha256,
    "ghcr/factory-web.image": "b".repeat(64),
  });
  expect(parsePushables(output, "npm")).toEqual([
    { name: "factory-cli-1.2.3.tgz", sha256 },
  ]);
  expect(parsePushables(output, "vcr")).toEqual([]);
});

it("refuses an empty output, and one that is not an object", () => {
  expect(() => parsePushables("", "npm")).toThrow(
    "Sign passed nothing to push",
  );
  expect(() => parsePushables("[]", "npm")).toThrow("not a JSON object");
});

it.each([
  ["a name that leaves its directory", { "npm/../evil.tgz": sha256 }],
  ["a nested name", { "npm/a/b.tgz": sha256 }],
  ["a short hash", { "npm/a.tgz": "abc" }],
  ["a hash that is not a string", { "npm/a.tgz": 1 }],
])("refuses %s", (_case, hashes) => {
  expect(() => parsePushables(JSON.stringify(hashes), "npm")).toThrow(
    "Invalid push entry npm/",
  );
});
