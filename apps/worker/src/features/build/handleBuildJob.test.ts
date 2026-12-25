import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Execute } from "@quantile-co/factory-shared/server/runner/types";
import { afterEach, beforeEach, expect, it } from "vitest";
import { type BuildOptions, build } from "./handleBuildJob.ts";

let root: string;
let calls: string[];

// pnpm packs, Nix builds each image and git reports a clean checkout.
const execute =
  (fail?: string): Execute =>
  async (program, args, execution) => {
    calls.push(`${program} ${args[0]}`);
    if (fail === program) throw new Error(`${program} failed`);
    if (program === "pnpm") {
      expect(execution?.cwd?.startsWith(join(root, "packages/"))).toBe(true);
      writeFileSync(args[2], `packed ${execution?.cwd?.split("/").at(-1)}`);
      return "";
    }
    if (program === "nix") {
      const image = join(root, `${args[1].replace(/\W/g, "-")}.tar.gz`);
      writeFileSync(image, `image ${args[1]}`);
      return image;
    }
    expect([program, ...args]).toEqual(["git", "diff", "--exit-code", "HEAD"]);
    return "";
  };

const run = async (overrides: Partial<BuildOptions> = {}, fail?: string) => {
  calls = [];
  await build(
    {
      root,
      output: join(root, "dist/build"),
      npm: ["packages/site"],
      daemons: [],
      ...overrides,
    },
    execute(fail),
  );
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "factory-build-"));
  mkdirSync(join(root, "packages/site"), { recursive: true });
  writeFileSync(
    join(root, "packages/site/package.json"),
    JSON.stringify({ name: "@acme/site", version: "1.2.3" }),
  );
  // A stale file from an earlier run must not reach the upload.
  mkdirSync(join(root, "dist/build/npm"), { recursive: true });
  writeFileSync(join(root, "dist/build/npm/stale.tgz"), "stale");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("packs the npm package under its short name and version", async () => {
  await run();
  expect(readdirSync(join(root, "dist/build"))).toEqual(["npm"]);
  expect(readdirSync(join(root, "dist/build/npm"))).toEqual(["site-1.2.3.tgz"]);
  expect(
    readFileSync(join(root, "dist/build/npm/site-1.2.3.tgz"), "utf8"),
  ).toBe("packed site");
  expect(calls).toEqual(["pnpm pack", "git diff"]);
});

it("packs every npm package directory it is given", async () => {
  mkdirSync(join(root, "packages/cli"));
  writeFileSync(
    join(root, "packages/cli/package.json"),
    JSON.stringify({ name: "@acme/cli", version: "4.5.6" }),
  );
  await run({ npm: ["packages/site", "packages/cli"] });
  expect(readdirSync(join(root, "dist/build/npm")).sort()).toEqual([
    "cli-4.5.6.tgz",
    "site-1.2.3.tgz",
  ]);
  expect(readFileSync(join(root, "dist/build/npm/cli-4.5.6.tgz"), "utf8")).toBe(
    "packed cli",
  );
  expect(calls).toEqual(["pnpm pack", "pnpm pack", "git diff"]);
});

it("builds each daemon image for the registry job without packing", async () => {
  await run({
    npm: [],
    daemons: [
      { name: "worker", installable: ".#worker-image" },
      { name: "mailer", installable: ".#mailer-image" },
    ],
  });
  expect(readdirSync(join(root, "dist/build"))).toEqual(["vcr"]);
  expect(readdirSync(join(root, "dist/build/vcr")).sort()).toEqual([
    "mailer.image",
    "worker.image",
  ]);
  expect(readFileSync(join(root, "dist/build/vcr/worker.image"), "utf8")).toBe(
    "image .#worker-image",
  );
  expect(calls).toEqual(["nix build", "nix build", "git diff"]);
});

it("builds each public image after the npm package", async () => {
  await run({
    images: [{ name: "factory-web", installable: ".#web-image" }],
  });
  expect(readdirSync(join(root, "dist/build")).sort()).toEqual(["ghcr", "npm"]);
  expect(readdirSync(join(root, "dist/build/ghcr"))).toEqual([
    "factory-web.image",
  ]);
  expect(
    readFileSync(join(root, "dist/build/ghcr/factory-web.image"), "utf8"),
  ).toBe("image .#web-image");
  expect(calls).toEqual(["pnpm pack", "nix build", "git diff"]);
});

it("fails when packing changes the checkout", async () => {
  await expect(run({}, "git")).rejects.toThrow("git failed");
});

it("refuses invalid options before running anything", async () => {
  for (const overrides of [
    { root: "relative" },
    { daemons: [{ name: "Worker", installable: ".#worker-image" }] },
    { daemons: [{ name: "worker", installable: "" }] },
    { images: [{ name: "Web", installable: ".#web-image" }] },
    { images: [{ name: "web", installable: "" }] },
    {
      images: [
        { name: "web", installable: ".#a" },
        { name: "web", installable: ".#b" },
      ],
    },
    {
      daemons: [
        { name: "worker", installable: ".#a" },
        { name: "worker", installable: ".#b" },
      ],
    },
  ]) {
    await expect(run(overrides)).rejects.toThrow("Invalid build options");
    expect(calls).toEqual([]);
  }
  expect(existsSync(join(root, "dist/build/npm/stale.tgz"))).toBe(true);
});
