import {
  chmodSync,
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
} from "@quantile-co/factory-runner/test/fake-namespace-job.ts";
import { afterEach, beforeEach, expect, it } from "vitest";
import { mutationJob } from "./mutation-job.ts";
import { testJob } from "./test-job.ts";

let root: string;
let job: FakeNamespaceJob;

// The repository's pnpm: records its arguments and whether it saw the job's
// OIDC request, then exits as told.
async function start(status: number): Promise<void> {
  job = await fakeNamespaceJob(root, "test", {
    QUANTILE_FACTORY_NIX_CACHE: "",
    FAKE_PNPM_STATUS: `${status}`,
  });
  const pnpm = join(root, "bin", "pnpm");
  writeFileSync(
    pnpm,
    `#!${process.execPath}
require("node:fs").appendFileSync(${JSON.stringify(join(root, "scripts"))}, process.argv.slice(2).join(" ") + (process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN ? " with the OIDC request" : "") + "\\n");
process.exit(Number(process.env.FAKE_PNPM_STATUS));
`,
  );
  chmodSync(pnpm, 0o755);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "factory-test-job-"));
});

afterEach(async () => {
  await job.close();
  rmSync(root, { recursive: true, force: true });
});

it("runs `pnpm run test` without the job's OIDC request", async () => {
  await start(0);
  await testJob(workflowEnv(job.environment));
  expect(readFileSync(join(root, "scripts"), "utf8")).toBe("run test\n");
  expect(job.outputs()).toEqual({});
});

it("fails with the script's exit code", async () => {
  await start(17);
  await expect(testJob(workflowEnv(job.environment))).rejects.toMatchObject({
    exitCode: 17,
    message: "test failed",
  });
  expect(readFileSync(join(root, "scripts"), "utf8")).toBe("run test\n");
});

it("runs the mutation task it is given, also without the job's OIDC request", async () => {
  await start(0);
  await mutationJob("test:unit:mutation", workflowEnv(job.environment));
  await mutationJob("test:mutation", workflowEnv(job.environment));
  expect(readFileSync(join(root, "scripts"), "utf8")).toBe(
    "run test:unit:mutation\nrun test:mutation\n",
  );
  expect(job.outputs()).toEqual({});
});
