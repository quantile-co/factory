import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pack } from "@quantile-co/factory-artifacts/adapters/unsigned-artifact.ts";
import { workflowEnv } from "@quantile-co/factory-config/adapters/workflow-env.ts";
import {
  type FakeNamespaceJob,
  fakeNamespaceJob,
} from "@quantile-co/factory-runner/adapters/fakes/fake-namespace-job.ts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fakeKeyPair } from "../adapters/fakes/fake-key-pair.ts";
import { NixVerifier } from "../adapters/nix-signer.ts";
import { sha256 } from "../adapters/node-volume.ts";
import { verifyManifest } from "../services/verify.ts";
import { turboMessage } from "../types/manifest.ts";
import { signJob } from "./sign-job.ts";

const main = fakeKeyPair();
const task = "a".repeat(16);
const report = {
  pnpm: { "sha512-AA==\ta@1.0.0": "1".repeat(64) },
  turbo: { [task]: sha256("artifact") },
};
let root: string;
let job: FakeNamespaceJob;
let turbo: Server;
/** Each upload the Turbo cache received. */
let uploads: { url: string; tag: string; token: string; body: string }[];
let logged: string[];

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "factory-sign-job-"));
  uploads = [];
  turbo = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      uploads.push({
        url: `${request.method} ${request.url}`,
        tag: String(request.headers["x-artifact-tag"]),
        token: String(request.headers.authorization),
        body: Buffer.concat(chunks).toString("utf8"),
      });
      response.end();
    });
  });
  await new Promise<void>((resolve) => {
    turbo.listen(0, "127.0.0.1", resolve);
  });
  const address = turbo.address();
  if (address === null || typeof address === "string")
    throw new Error("The Turbo cache has no port");
  job = await fakeNamespaceJob(root, "check", {
    QUANTILE_FACTORY_NIX_CACHE: "cachix",
    QUANTILE_FACTORY_PUBLIC_KEY: main.publicKey,
    QUANTILE_FACTORY_SIGNING_VAULT_OBJECT: "signing-key",
    FAKE_TURBO_API: `http://127.0.0.1:${address.port}`,
  });
  job.secret("signing-key", main.secret);
  logged = [];
  vi.spyOn(console, "log").mockImplementation((message: string) => {
    logged.push(message);
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await job.close();
  await new Promise<void>((resolve) => {
    turbo.close(() => {
      resolve();
    });
  });
  rmSync(root, { recursive: true, force: true });
});

// What main's job left: its report and one Turbo artifact, packed into the
// run's unsigned file. Returns the SHA-256 the job passed.
function leave(): string {
  const left = join(root, "left");
  mkdirSync(join(left, "turbo"), { recursive: true });
  writeFileSync(join(left, "report.json"), JSON.stringify(report));
  writeFileSync(join(left, "turbo", task), "artifact");
  return pack(left, job.artifact("unsigned", "factory/1"));
}

it("signs and pushes what main's job left, then signs its report into the manifest", async () => {
  const unsignedSha256 = leave();
  await signJob(
    workflowEnv({
      ...job.environment,
      QUANTILE_FACTORY_UNSIGNED_SHA256: unsignedSha256,
    }),
  );
  const verifier = new NixVerifier(main.publicKey);
  expect(uploads).toHaveLength(1);
  expect(uploads[0]).toMatchObject({
    url: `PUT /v8/artifacts/${task}?slug=main`,
    token: "Bearer nsct_fixture",
    body: "artifact",
  });
  expect(
    verifier.verify(
      turboMessage("main", task, sha256("artifact")),
      uploads[0]?.tag ?? "",
    ),
  ).toBe(true);
  expect(
    verifyManifest(
      verifier,
      readFileSync(job.artifact("signed", "factory/cache.json"), "utf8"),
      "quantile-co/factory",
    ),
  ).toEqual({
    pnpm: report.pnpm,
    sections: { check: { turbo: report.turbo } },
  });
  expect(logged).toEqual([
    "Pushed 1 Turbo artifacts and 0 Nix paths to cachix.",
    "Signed the check section of the cache manifest.",
  ]);
  // Only the signing login reveals the key; the runner's own identity moves
  // the files.
  expect(
    job.calls().map((call) => call.replace(/manifest-\w+/, "manifest-*")),
  ).toEqual([
    "artifact download factory/1 $WORK/unsigned --namespace unsigned",
    "auth exchange-oidc-token --keychain namespace-nix-signing --tenant_id tenant_fixture --token oidc for namespace-nix-signing --duration 15m",
    "as namespace-nix-signing: vault export --envdef $WORK/namespace-nix-signing.envdef",
    "cache turborepo setup --team main --token_duration 1h -o json",
    "artifact download factory/cache.json $WORK/manifest-*/cache.json --namespace signed",
    "artifact upload $WORK/cache.json factory/cache.json --namespace signed",
  ]);
});

it("signs nothing when the unsigned file is not the one main's job reported", async () => {
  leave();
  await expect(
    signJob(
      workflowEnv({
        ...job.environment,
        QUANTILE_FACTORY_UNSIGNED_SHA256: "0".repeat(64),
      }),
    ),
  ).rejects.toThrow("does not match the SHA-256");
  expect(job.calls()).toEqual([
    "artifact download factory/1 $WORK/unsigned --namespace unsigned",
  ]);
  expect(uploads).toEqual([]);
  expect(existsSync(job.artifact("signed", "factory/cache.json"))).toBe(false);
});

it("fails when the job left no unsigned file", async () => {
  await expect(
    signJob(
      workflowEnv({
        ...job.environment,
        QUANTILE_FACTORY_UNSIGNED_SHA256: "0".repeat(64),
      }),
    ),
  ).rejects.toThrow("The job left no unsigned file");
});

it("refuses a signing key that is not the public key's", async () => {
  job.secret("signing-key", fakeKeyPair().secret);
  const unsignedSha256 = leave();
  await expect(
    signJob(
      workflowEnv({
        ...job.environment,
        QUANTILE_FACTORY_UNSIGNED_SHA256: unsignedSha256,
      }),
    ),
  ).rejects.toThrow(
    "The cache signing key does not match the cache public key",
  );
  expect(uploads).toEqual([]);
  expect(existsSync(job.artifact("signed", "factory/cache.json"))).toBe(false);
});
