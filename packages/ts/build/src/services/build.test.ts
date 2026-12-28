import { expect, it } from "vitest";
import { FakePackager } from "../adapters/fakes/fake-packager.ts";
import type { BuildOptions } from "../types/build-options.ts";
import { build } from "./build.ts";

const options: BuildOptions = {
  root: "/repo",
  output: "/repo/dist/build",
  npm: ["packages/site"],
  daemons: [],
  images: [],
};

async function run(
  overrides: Partial<BuildOptions> = {},
): Promise<{ packager: FakePackager; logged: string[] }> {
  const packager = new FakePackager();
  const logged: string[] = [];
  await build(
    { packager, log: (message) => logged.push(message) },
    { ...options, ...overrides },
  );
  return { packager, logged };
}

it("clears the output, packs each npm package, then checks the checkout is unchanged", async () => {
  const { packager, logged } = await run({
    npm: ["packages/site", "packages/cli"],
  });
  expect(packager.calls).toEqual([
    "clear /repo/dist/build",
    "pack packages/site /repo/dist/build/npm/",
    "pack packages/cli /repo/dist/build/npm/",
    "unchanged",
  ]);
  expect(logged).toEqual(["Packed site-1.2.3.tgz", "Packed cli-1.2.3.tgz"]);
});

it("builds each daemon image under vcr/ and each public image under ghcr/, after the packages", async () => {
  const { packager, logged } = await run({
    daemons: [
      { name: "worker", installable: ".#worker-image" },
      { name: "mailer", installable: ".#mailer-image" },
    ],
    images: [{ name: "factory-web", installable: ".#web-image" }],
  });
  expect(packager.calls).toEqual([
    "clear /repo/dist/build",
    "pack packages/site /repo/dist/build/npm/",
    "image .#worker-image /repo/dist/build/vcr/worker.image",
    "image .#mailer-image /repo/dist/build/vcr/mailer.image",
    "image .#web-image /repo/dist/build/ghcr/factory-web.image",
    "unchanged",
  ]);
  expect(logged.at(-1)).toBe(
    "Built factory-web from /nix/store/--web-image.tar.gz",
  );
});

it("fails when packing changed the checkout", async () => {
  const packager = new FakePackager();
  packager.failing = "unchanged";
  await expect(
    build({ packager, log: () => undefined }, options),
  ).rejects.toThrow("unchanged failed");
});

it("stops at the first package or image that fails", async () => {
  const packager = new FakePackager();
  packager.failing = "pack";
  await expect(
    build(
      { packager, log: () => undefined },
      { ...options, images: [{ name: "web", installable: ".#web" }] },
    ),
  ).rejects.toThrow("pack failed");
  expect(packager.calls).toEqual([
    "clear /repo/dist/build",
    "pack packages/site /repo/dist/build/npm/",
  ]);
});

it.each<[string, Partial<BuildOptions>]>([
  ["a relative root", { root: "relative" }],
  ["a relative output", { output: "dist/build" }],
  [
    "a daemon whose name is no slug",
    { daemons: [{ name: "Worker", installable: ".#worker-image" }] },
  ],
  [
    "a daemon with no installable",
    { daemons: [{ name: "worker", installable: "" }] },
  ],
  [
    "an image named twice",
    {
      images: [
        { name: "web", installable: ".#a" },
        { name: "web", installable: ".#b" },
      ],
    },
  ],
])(
  "refuses %s before clearing or running anything",
  async (_case, overrides) => {
    const packager = new FakePackager();
    await expect(
      build({ packager, log: () => undefined }, { ...options, ...overrides }),
    ).rejects.toThrow("Invalid build options");
    expect(packager.calls).toEqual([]);
  },
);
