import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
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
import { workflowEnv } from "@quantile-co/factory-config/adapters/workflow-env.ts";
import {
  type FakeNamespaceJob,
  fakeNamespaceJob,
} from "@quantile-co/factory-runner/adapters/fakes/fake-namespace-job.ts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RegistryKind } from "../types/pushable.ts";
import { pushJob } from "./push-job.ts";

const sha = "a".repeat(40);
let root: string;
let job: FakeNamespaceJob | undefined;
let github: Server | undefined;
let logged: string[];

/** One call of the fake npm or skopeo. */
interface Call {
  readonly program: string;
  readonly args: readonly string[];
  /** Which stored tokens the program was started with. */
  readonly tokens: readonly string[];
  /** The user config npm was pointed at. */
  readonly config?: string;
}

function digest(bytes: Readonly<Buffer>): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function executable(name: string, code: string): void {
  const file = join(root, "bin", name);
  writeFileSync(
    file,
    `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(join(root, "calls"))}, JSON.stringify({ program: ${JSON.stringify(name)}, args, tokens: ["GH_TOKEN", "NPM_TOKEN", "NODE_AUTH_TOKEN"].filter((name) => name in process.env), config: process.env.NPM_CONFIG_USERCONFIG && fs.readFileSync(process.env.NPM_CONFIG_USERCONFIG, "utf8") }) + "\\n");
${code}`,
  );
  chmodSync(file, 0o755);
}

interface Pushed {
  /** The job's failure message, or undefined when it succeeded. */
  readonly failure: string | undefined;
  readonly calls: readonly Call[];
  readonly nsc: readonly string[];
  readonly summary: string;
}

/**
 * Run Build's Push for `kind`. `signed` holds what Sign wrote to the signed
 * area, by name under the commit's push key; `hashes` is the job output
 * Sign passed. `commit` says what GitHub answers about the commit.
 */
async function push(
  kind: RegistryKind,
  signed: Readonly<Record<string, Buffer>>,
  hashes: Readonly<Record<string, string>>,
  commit: { readonly verified?: boolean; readonly passed?: boolean } = {},
  packages: readonly string[] = ["@quantile-co/factory"],
): Promise<Pushed> {
  github = createServer((request, response) => {
    const url = request.url ?? "";
    const json = (body: unknown): void => {
      response.end(JSON.stringify(body));
    };
    if (request.headers.authorization !== "Bearer fixture-github-token")
      response.writeHead(401).end();
    else if (url === `/repos/quantile-co/factory/commits/${sha}`)
      json({ commit: { verification: { verified: commit.verified ?? true } } });
    else if (
      url ===
      `/repos/quantile-co/factory/commits/${sha}/check-runs?check_name=All&status=completed`
    )
      json({
        check_runs: [
          { conclusion: commit.passed === false ? "failure" : "success" },
        ],
      });
    else response.writeHead(404).end();
  });
  const server = github;
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("The GitHub API has no port");
  const started = await fakeNamespaceJob(root, "build", {
    GITHUB_API_URL: `http://127.0.0.1:${address.port}`,
    GH_TOKEN: "fixture-github-token",
    NPM_TOKEN: "fixture-npm-token",
    NODE_AUTH_TOKEN: "fixture-node-token",
    QUANTILE_FACTORY_PUSH_HASHES: JSON.stringify(hashes),
    QUANTILE_FACTORY_NPM: join(root, "bin/npm"),
    QUANTILE_FACTORY_SKOPEO: join(root, "bin/skopeo"),
    QUANTILE_FACTORY_NPM_PACKAGES: JSON.stringify(packages),
    QUANTILE_FACTORY_VERCEL_TEAM_ID: "team_fixture",
    QUANTILE_FACTORY_VERCEL_TEAM_SLUG: "acme",
    QUANTILE_FACTORY_VERCEL_PROJECT: "site",
  });
  job = started;
  for (const [name, bytes] of Object.entries(signed))
    writeFileSync(
      started.artifact("signed", `factory/push/${sha}/${name}`),
      bytes,
    );
  writeFileSync(join(root, "calls"), "");
  executable("npm", "");
  // skopeo writes its login where --authfile names and the pushed digest
  // where --digestfile names.
  executable(
    "skopeo",
    `if (args[0] === "login") fs.writeFileSync(args[args.indexOf("--authfile") + 1], "{}");
const at = args.indexOf("--digestfile");
if (at >= 0) fs.writeFileSync(args[at + 1], "sha256:${"b".repeat(64)}");`,
  );
  let failure: string | undefined;
  try {
    await pushJob(kind, workflowEnv(started.environment));
  } catch (error) {
    failure = error instanceof Error ? error.message : "not an Error";
  }
  return {
    failure,
    calls: readFileSync(join(root, "calls"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Call),
    nsc: started.calls(),
    summary: readFileSync(join(root, "summary"), "utf8"),
  };
}

function tarball(name: string, version: string): Buffer {
  const source = mkdtempSync(join(root, "pack-"));
  mkdirSync(join(source, "package"));
  writeFileSync(
    join(source, "package", "README.md"),
    "a file before the manifest",
  );
  writeFileSync(
    join(source, "package", "package.json"),
    JSON.stringify({ name, version }),
  );
  return execFileSync("tar", [
    "-czf",
    "-",
    "-C",
    source,
    "package/README.md",
    "package/package.json",
  ]);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "factory-push-job-"));
  logged = [];
  vi.spyOn(console, "log").mockImplementation((message: string) => {
    logged.push(message);
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await job?.close();
  job = undefined;
  const server = github;
  github = undefined;
  if (server !== undefined)
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  rmSync(root, { recursive: true, force: true });
});

const file = "factory-9.8.7.tgz";

it("stages the tarball Sign passed with only the job's OIDC identity", async () => {
  const bytes = tarball("@quantile-co/factory", "9.8.7");
  const { failure, calls, nsc, summary } = await push(
    "npm",
    { [`npm/${file}`]: bytes },
    { [`npm/${file}`]: digest(bytes) },
  );
  expect(failure).toBeUndefined();
  // Namespace accepts only the push-npm audience, which may read only Sign's
  // npm output.
  expect(nsc).toEqual([
    "auth exchange-oidc-token --keychain namespace-push-npm --tenant_id tenant_fixture --token oidc for namespace-push-npm --duration 15m",
    `as namespace-push-npm: artifact download factory/push/${sha}/npm/${file} $WORK/${file} --namespace signed`,
  ]);
  // npm gets no stored token and an empty user config.
  expect(calls).toEqual([
    {
      program: "npm",
      args: [
        "stage",
        "publish",
        "--ignore-scripts",
        expect.stringMatching(new RegExp(`/${file}$`, "u")),
      ],
      tokens: [],
      config: "",
    },
  ]);
  // The work directory, with the tarball and keychain, is gone.
  expect(existsSync(calls[0]?.args.at(-1) ?? "")).toBe(false);
  expect(logged).toEqual([`Pushed @quantile-co/factory@9.8.7 from ${sha}`]);
  expect(summary).toBe(
    `Pushed for \`${sha}\`:\n- \`@quantile-co/factory@9.8.7\`\n\nA maintainer approves each staged version on npm.\n`,
  );
});

it("stages every package's tarball, and none if one is wrong", async () => {
  const utils = tarball("@quantile-co/factory-utils", "0.8.0");
  const cli = tarball("@quantile-co/factory-cli", "0.8.0");
  const names = ["@quantile-co/factory-utils", "@quantile-co/factory-cli"];
  const staged = await push(
    "npm",
    {
      "npm/factory-utils-0.8.0.tgz": utils,
      "npm/factory-cli-0.8.0.tgz": cli,
    },
    {
      "npm/factory-utils-0.8.0.tgz": digest(utils),
      "npm/factory-cli-0.8.0.tgz": digest(cli),
    },
    {},
    names,
  );
  expect(staged.failure).toBeUndefined();
  expect(
    staged.calls.map(({ args }) => args.at(-1)?.split("/").at(-1)),
  ).toEqual(["factory-utils-0.8.0.tgz", "factory-cli-0.8.0.tgz"]);
});

it("stages nothing for two versions of one package and none of the other", async () => {
  const utils = tarball("@quantile-co/factory-utils", "0.8.0");
  const older = tarball("@quantile-co/factory-utils", "0.7.9");
  const { failure, calls } = await push(
    "npm",
    {
      "npm/factory-utils-0.8.0.tgz": utils,
      "npm/factory-utils-0.7.9.tgz": older,
    },
    {
      "npm/factory-utils-0.8.0.tgz": digest(utils),
      "npm/factory-utils-0.7.9.tgz": digest(older),
    },
    {},
    ["@quantile-co/factory-utils", "@quantile-co/factory-cli"],
  );
  expect(failure).toBe("Sign passed two tarballs of one package");
  expect(calls).toEqual([]);
});

interface Fault {
  /** What the signed area serves instead of the good tarball. */
  readonly bytes?: () => Buffer;
  /** Whether Sign's hash is of the served bytes. */
  readonly hashed?: boolean;
  readonly commit?: { readonly verified?: boolean; readonly passed?: boolean };
  /** Whether Sign passed a second tarball. */
  readonly extra?: boolean;
}

it.each<[string, Fault, string]>([
  [
    "a tarball a branch replaced in the signed area",
    { bytes: () => tarball("@quantile-co/factory", "9.8.6") },
    `npm/${file} does not match the SHA-256 Sign passed`,
  ],
  [
    "another package under the expected name",
    {
      bytes: () => tarball("@quantile-co/factory-other", "9.8.7"),
      hashed: true,
    },
    `${file} holds @quantile-co/factory-other@9.8.7, not one of @quantile-co/factory`,
  ],
  [
    "another version under the expected name",
    { bytes: () => tarball("@quantile-co/factory", "9.8.6"), hashed: true },
    `${file} holds @quantile-co/factory@9.8.6, not one of @quantile-co/factory`,
  ],
  [
    "an unsigned commit",
    { commit: { verified: false } },
    `${sha} is not a verified signed commit`,
  ],
  [
    "a commit that hasn't passed All",
    { commit: { passed: false } },
    `${sha} has not passed All`,
  ],
  [
    "a tarball for no package",
    { extra: true },
    "Sign passed 2 npm tarballs for 1 packages",
  ],
])("refuses %s before staging", async (_case, fault, reason) => {
  const good = tarball("@quantile-co/factory", "9.8.7");
  const served = fault.bytes?.() ?? good;
  const extra = fault.extra === true;
  const { failure, calls, summary } = await push(
    "npm",
    {
      [`npm/${file}`]: served,
      ...(extra ? { "npm/factory-9.8.8.tgz": good } : {}),
    },
    {
      [`npm/${file}`]: digest(fault.hashed === true ? served : good),
      ...(extra ? { "npm/factory-9.8.8.tgz": digest(good) } : {}),
    },
    fault.commit,
  );
  expect(failure).toBe(reason);
  expect(calls).toEqual([]);
  expect(summary).toBe("");
});

it("refuses an image a branch replaced before asking Vercel for a token", async () => {
  const fetched = vi.spyOn(globalThis, "fetch");
  const { failure, calls, nsc } = await push(
    "vcr",
    { "vcr/worker.image": Buffer.from("evil bytes") },
    { "vcr/worker.image": digest(Buffer.from("image bytes")) },
  );
  expect(failure).toBe(
    "vcr/worker.image does not match the SHA-256 Sign passed",
  );
  // VCR's job reads Sign's output with the runner's own Namespace identity,
  // and asks nothing of GitHub or Vercel.
  expect(nsc).toEqual([
    `artifact download factory/push/${sha}/vcr/worker.image $WORK/worker.image --namespace signed`,
  ]);
  expect(calls).toEqual([]);
  expect(fetched).not.toHaveBeenCalled();
});

it("pushes each public image Sign passed to ghcr.io under the revision and latest", async () => {
  const image = Buffer.from("image bytes");
  const { failure, calls, summary } = await push(
    "ghcr",
    { "ghcr/factory-web.image": image },
    { "ghcr/factory-web.image": digest(image) },
  );
  expect(failure).toBeUndefined();
  // The job token logs in as the repository owner, read from stdin.
  expect(calls[0]?.args).toEqual([
    "login",
    "--authfile",
    expect.stringMatching(/auth\.json$/u),
    "--username",
    "quantile-co",
    "--password-stdin",
    "ghcr.io",
  ]);
  expect(
    calls
      .filter(({ args }) => args[2] === "copy")
      .map(({ args }) => args.at(-1)),
  ).toEqual([
    `docker://ghcr.io/quantile-co/factory-web:${sha}`,
    "docker://ghcr.io/quantile-co/factory-web:latest",
  ]);
  expect(calls.every(({ program }) => program === "skopeo")).toBe(true);
  expect(summary).toContain(
    `- \`ghcr.io/quantile-co/factory-web@sha256:${"b".repeat(64)}\`\n`,
  );
});

it.each([
  [
    "an unsigned commit",
    { verified: false },
    "is not a verified signed commit",
  ],
  ["a commit that hasn't passed All", { passed: false }, "has not passed All"],
] as const)(
  "refuses %s before pushing an image",
  async (_case, commit, reason) => {
    const image = Buffer.from("image bytes");
    const { failure, calls, nsc } = await push(
      "ghcr",
      { "ghcr/factory-web.image": image },
      { "ghcr/factory-web.image": digest(image) },
      commit,
    );
    expect(failure).toBe(`${sha} ${reason}`);
    expect(calls).toEqual([]);
    expect(nsc).toEqual([]);
  },
);
