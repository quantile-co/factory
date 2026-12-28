import {
  chmodSync,
  existsSync,
  mkdtempSync,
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
import { checkJob } from "./check-job.ts";

// A well-formed Nix public key; the Turbo proxy parses it.
const publicKey = `fixture:${Buffer.alloc(32, 1).toString("base64")}`;
let root: string;
let job: FakeNamespaceJob;
let logged: string[];

/** What the repository's `pnpm run <script>` was called with. */
interface Script {
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string | undefined>>;
}

function scripts(): Script[] {
  const file = join(root, "scripts");
  return existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Script)
    : [];
}

function executable(name: string, code: string): void {
  const file = join(root, "bin", name);
  writeFileSync(file, `#!${process.execPath}\n${code}`);
  chmodSync(file, 0o755);
}

async function start(settings: Readonly<NodeJS.ProcessEnv>): Promise<void> {
  job = await fakeNamespaceJob(root, "check", {
    QUANTILE_FACTORY_PUBLIC_KEY: publicKey,
    ...settings,
  });
  // The repository's script: records how it was called, exits as told.
  executable(
    "pnpm",
    `require("node:fs").appendFileSync(${JSON.stringify(join(root, "scripts"))}, JSON.stringify({ args: process.argv.slice(2), env: process.env }) + "\\n");
process.exit(Number(process.env.FAKE_PNPM_STATUS ?? 0));`,
  );
  // A Nix store that registered nothing during the job.
  executable("nix", `console.log(JSON.stringify({ info: {} }));`);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "factory-check-job-"));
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

it("runs the repository's check script with the caches and without the job's OIDC request", async () => {
  await start({ QUANTILE_FACTORY_NIX_CACHE: "cachix" });
  await checkJob(workflowEnv(job.environment));
  const [script, ...others] = scripts();
  expect(others).toEqual([]);
  expect(script?.args).toEqual(["run", "check"]);
  // The script reaches Turbo only through the verifying proxy, read-only on
  // a branch, and never holds what would let it sign or publish.
  expect(script?.env).toMatchObject({
    TURBO_API: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/u),
    TURBO_TOKEN: "local-proxy",
    TURBO_CACHE: "local:rw,remote:r",
  });
  expect(script?.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN).toBeUndefined();
  expect(script?.env.ACTIONS_ID_TOKEN_REQUEST_URL).toBeUndefined();
  expect(script?.env.QUANTILE_FACTORY_NIX_CACHE).toBeUndefined();
  // A branch leaves nothing for Sign.
  expect(job.outputs()).toEqual({});
  expect(logged).toEqual([]);
  expect(job.calls()).toEqual([
    "cache turborepo setup --team main --token_duration 2h -o json",
  ]);
});

it("on main leaves what the job built and used for Sign and passes its SHA-256", async () => {
  await start({
    QUANTILE_FACTORY_NIX_CACHE: "cachix",
    QUANTILE_FACTORY_UNSIGNED_DIR: join(root, "unsigned"),
  });
  await checkJob(workflowEnv(job.environment));
  expect(scripts()[0]?.env.TURBO_RUN_SUMMARY).toBe("true");
  const { unsigned } = job.outputs();
  expect(unsigned).toMatch(/^[0-9a-f]{64}$/u);
  expect(existsSync(job.artifact("unsigned", "factory/1"))).toBe(true);
  expect(
    JSON.parse(readFileSync(join(root, "unsigned", "report.json"), "utf8")),
  ).toEqual({
    pnpm: {},
    turbo: {},
  });
  expect(logged.at(-1)).toMatch(
    new RegExp(
      `^Left .*0 unsigned Nix paths.* for the Sign job \\(sha256 ${unsigned}\\)\\.$`,
      "u",
    ),
  );
});

it("fails with the script's exit code, and still leaves nothing signed", async () => {
  await start({
    QUANTILE_FACTORY_NIX_CACHE: "cachix",
    QUANTILE_FACTORY_UNSIGNED_DIR: join(root, "unsigned"),
    FAKE_PNPM_STATUS: "3",
  });
  await expect(checkJob(workflowEnv(job.environment))).rejects.toMatchObject({
    exitCode: 3,
    message: "check failed",
  });
  expect(job.outputs()).toEqual({});
  expect(existsSync(job.artifact("unsigned", "factory/1"))).toBe(false);
});

it("runs the script without caches when the workflow names no Nix cache", async () => {
  await start({ QUANTILE_FACTORY_NIX_CACHE: "" });
  await checkJob(workflowEnv(job.environment));
  expect(scripts()[0]?.args).toEqual(["run", "check"]);
  expect(scripts()[0]?.env.TURBO_API).toBeUndefined();
  expect(job.calls()).toEqual([]);
});
