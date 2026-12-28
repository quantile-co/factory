import { expect, it } from "vitest";
import {
  type BuildOptions,
  isBuildable,
  parseBuildArguments,
  usage,
} from "./build-options.ts";

it("reads each repeated option, with its value after it or after =", () => {
  expect(
    parseBuildArguments([
      "--npm",
      "apps/ts/cli",
      "--npm=packages/ts/check",
      "--daemon",
      "worker=.#worker-image",
      "--ghcr",
      "factory-web=.#web-image",
      "--ghcr=docs=.#docs-image?rev=1",
    ]),
  ).toEqual({
    npm: ["apps/ts/cli", "packages/ts/check"],
    daemons: [{ name: "worker", installable: ".#worker-image" }],
    images: [
      { name: "factory-web", installable: ".#web-image" },
      // Only the first = splits the name from the installable.
      { name: "docs", installable: ".#docs-image?rev=1" },
    ],
  });
  expect(parseBuildArguments([])).toEqual({ npm: [], daemons: [], images: [] });
});

it.each([
  [["extra"]],
  [["--npm"]],
  [["--unknown", "value"]],
  [["--npm", "apps/ts/cli", "volume"]],
])("answers %j with the usage", (args) => {
  expect(() => parseBuildArguments(args)).toThrow(usage);
});

it("reads an image without = as one with no installable, which is not buildable", () => {
  const { daemons } = parseBuildArguments(["--daemon", "worker"]);
  expect(daemons).toEqual([{ name: "worker", installable: "" }]);
  const options: BuildOptions = {
    root: "/repo",
    output: "/repo/dist/build",
    npm: [],
    daemons: [],
    images: [],
  };
  expect(isBuildable(options)).toBe(true);
  expect(isBuildable({ ...options, daemons })).toBe(false);
  expect(isBuildable({ ...options, root: "repo" })).toBe(false);
  expect(isBuildable({ ...options, output: "dist/build" })).toBe(false);
});
