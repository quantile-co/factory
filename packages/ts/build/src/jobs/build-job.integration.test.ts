import {
  chmodSync,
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
import { workflowEnv } from "@quantile-co/factory-config/adapters/workflow-env.ts";
import {
  type FakeNamespaceJob,
  fakeNamespaceJob,
} from "@quantile-co/factory-runner/adapters/fakes/fake-namespace-job.ts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildJob } from "./build-job.ts";

let root: string;
let job: FakeNamespaceJob;
let logged: string[];

/** Each command the job ran, as `<program> <arguments>`, in order. */
function commands(): string[] {
  const file = join(root, "commands");
  return existsSync(file)
    ? readFileSync(file, "utf8").split("\n").filter(Boolean)
    : [];
}

function executable(name: string, code: string): void {
  const file = join(root, "bin", name);
  writeFileSync(
    file,
    `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(join(root, "commands"))}, ${JSON.stringify(name)} + " " + args.join(" ").replaceAll(${JSON.stringify(root)}, "$ROOT") + "\\n");
${code}`,
  );
  chmodSync(file, 0o755);
}

async function start(
  settings: Readonly<NodeJS.ProcessEnv> = {},
): Promise<void> {
  job = await fakeNamespaceJob(root, "build", settings);
  const workspace = join(root, "workspace");
  mkdirSync(join(workspace, "packages/site"), { recursive: true });
  writeFileSync(
    join(workspace, "packages/site/package.json"),
    JSON.stringify({ name: "@acme/site", version: "1.2.3" }),
  );
  // pnpm runs the repository's test script and packs a package directory.
  executable(
    "pnpm",
    `if (args[0] === "pack") fs.writeFileSync(args[2], "packed " + process.cwd().split("/").at(-1));
else process.exit(Number(process.env.FAKE_TEST_STATUS ?? 0));`,
  );
  // Nix builds each image archive.
  executable(
    "nix",
    `if (args[0] === "build") {
  const archive = ${JSON.stringify(root)} + "/" + args[1].replace(/\\W/g, "-") + ".tar.gz";
  fs.writeFileSync(archive, "image " + args[1]);
  console.log(archive);
} else console.log(JSON.stringify({ info: {} }));`,
  );
  executable("git", "");
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "factory-build-job-"));
  logged = [];
  vi.spyOn(console, "log").mockImplementation((message: string) => {
    logged.push(message);
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await job.close();
  rmSync(root, { recursive: true, force: true });
});

it("runs the tests, then writes what each Push job pushes into dist/build", async () => {
  await start();
  await buildJob(
    [
      "--npm",
      "packages/site",
      "--daemon=worker=.#worker-image",
      "--ghcr",
      "factory-web=.#web-image",
    ],
    workflowEnv(job.environment),
  );
  expect(commands()).toEqual([
    "pnpm run test",
    "pnpm pack --out $ROOT/workspace/dist/build/npm/site-1.2.3.tgz",
    "nix build .#worker-image --no-link --print-out-paths",
    "nix build .#web-image --no-link --print-out-paths",
    "git diff --exit-code HEAD",
  ]);
  const output = join(root, "workspace/dist/build");
  expect(readdirSync(output).sort()).toEqual(["ghcr", "npm", "vcr"]);
  expect(readFileSync(join(output, "npm/site-1.2.3.tgz"), "utf8")).toBe(
    "packed site",
  );
  expect(readFileSync(join(output, "vcr/worker.image"), "utf8")).toBe(
    "image .#worker-image",
  );
  expect(readFileSync(join(output, "ghcr/factory-web.image"), "utf8")).toBe(
    "image .#web-image",
  );
  expect(logged).toEqual([
    "Packed site-1.2.3.tgz",
    `Built worker from ${root}/--worker-image.tar.gz`,
    `Built factory-web from ${root}/--web-image.tar.gz`,
  ]);
  // Off main the job leaves nothing for Sign.
  expect(job.outputs()).toEqual({});
  expect(job.calls()).toEqual([]);
});

it("on main writes the output under push/ in the unsigned file and passes its SHA-256", async () => {
  await start({
    QUANTILE_FACTORY_NIX_CACHE: "cachix",
    QUANTILE_FACTORY_PUBLIC_KEY: `fixture:${Buffer.alloc(32, 1).toString("base64")}`,
    QUANTILE_FACTORY_UNSIGNED_DIR: join(root, "unsigned"),
  });
  await buildJob(["--npm", "packages/site"], workflowEnv(job.environment));
  expect(
    readFileSync(join(root, "unsigned/push/npm/site-1.2.3.tgz"), "utf8"),
  ).toBe("packed site");
  expect(existsSync(join(root, "workspace/dist/build"))).toBe(false);
  expect(job.outputs().unsigned).toMatch(/^[0-9a-f]{64}$/u);
  expect(existsSync(job.artifact("unsigned", "factory/1"))).toBe(true);
});

it("builds nothing when the tests fail", async () => {
  await start({ FAKE_TEST_STATUS: "2" });
  await expect(
    buildJob(["--npm", "packages/site"], workflowEnv(job.environment)),
  ).rejects.toMatchObject({ exitCode: 2, message: "test failed" });
  expect(commands()).toEqual(["pnpm run test"]);
  expect(existsSync(join(root, "workspace/dist/build"))).toBe(false);
});

it("refuses arguments it does not know before running anything", async () => {
  await start();
  await expect(
    buildJob(["--docker", "x"], workflowEnv(job.environment)),
  ).rejects.toThrow("Usage: build");
  expect(commands()).toEqual([]);
});
