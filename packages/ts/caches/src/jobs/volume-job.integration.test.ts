import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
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
import { fakeKeyPair } from "../adapters/fakes/fake-key-pair.ts";
import { NixSigner } from "../adapters/nix-signer.ts";
import { sha256 } from "../adapters/node-volume.ts";
import { updateManifest } from "../services/sign.ts";
import { volumeJob } from "./volume-job.ts";

const main = fakeKeyPair();
const [listed, unlisted] = ["a", "b"].map((c) => c.repeat(16)) as [
  string,
  string,
];
let root: string;
let job: FakeNamespaceJob;
let cache: string;
let logged: string[];

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "factory-volume-job-"));
  job = await fakeNamespaceJob(root, "check", {
    QUANTILE_FACTORY_NIX_CACHE: "cachix",
    QUANTILE_FACTORY_PUBLIC_KEY: main.publicKey,
  });
  cache = join(root, "workspace", ".turbo", "cache");
  mkdirSync(cache, { recursive: true });
  for (const hash of [listed, unlisted])
    writeFileSync(join(cache, `${hash}.tar.zst`), `body ${hash}`);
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

function manifest(keys = main): string {
  return updateManifest(
    new NixSigner(keys.secret, keys.publicKey),
    undefined,
    "quantile-co/factory",
    "check",
    { pnpm: {}, turbo: { [listed]: sha256(`body ${listed}`) } },
  );
}

it("keeps what main's signed manifest lists and deletes the rest", async () => {
  writeFileSync(job.artifact("signed", "factory/cache.json"), manifest());
  await volumeJob([], workflowEnv(job.environment));
  expect(logged).toEqual([
    "Checking the caches against main's signed manifest.",
    "Turbo: kept 1 entries, deleted 1.",
  ]);
  expect(readdirSync(cache)).toEqual([
    `${listed}-meta.json`,
    `${listed}.tar.zst`,
  ]);
  // The runner's own identity reads the signed area; the job logs in nowhere.
  expect(
    job.calls().map((call) => call.replace(/manifest-\w+/, "manifest-*")),
  ).toEqual([
    "artifact download factory/cache.json $WORK/manifest-*/cache.json --namespace signed",
  ]);
});

it("empties the caches when no manifest is stored or another key signed it", async () => {
  await volumeJob([], workflowEnv(job.environment));
  expect(logged).toEqual([
    "No cache manifest that main signed for this repository; emptying the caches.",
    "Turbo: kept 0 entries, deleted 2.",
  ]);
  writeFileSync(join(cache, `${listed}.tar.zst`), `body ${listed}`);
  writeFileSync(
    job.artifact("signed", "factory/cache.json"),
    manifest(fakeKeyPair()),
  );
  await volumeJob([], workflowEnv(job.environment));
  expect(readdirSync(cache)).toEqual([]);
});

it("empties the caches and says why when the store fails", async () => {
  // A store that fails for another reason than a missing manifest.
  writeFileSync(join(root, "bin", "nsc"), "#!/bin/sh\nexit 1\n");
  await volumeJob([], workflowEnv(job.environment));
  expect(logged).toEqual([
    "Could not download factory/cache.json from signed",
    "No cache manifest that main signed for this repository; emptying the caches.",
    "Turbo: kept 0 entries, deleted 2.",
  ]);
});

it("checks the pnpm store too when the job's environment names one", async () => {
  await volumeJob(
    [],
    workflowEnv({
      ...job.environment,
      pnpm_config_store_dir: join(root, "store"),
    }),
  );
  expect(logged.slice(1)).toEqual([
    "pnpm: kept 0 listed index rows; deleted 0 store files.",
    "Turbo: kept 0 entries, deleted 2.",
  ]);
});

it("rejects arguments other than nix", async () => {
  await expect(
    volumeJob(["turbo"], workflowEnv(job.environment)),
  ).rejects.toThrow("Usage: volume [nix]");
});
