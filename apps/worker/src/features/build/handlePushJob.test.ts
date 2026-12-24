import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";

const sha = "a".repeat(40);
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

const digest = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");

// Run Build's Push as the workflow does: Worker's index.ts under Bun, stub nsc and npm, and a local
// server for GitHub's API and OIDC endpoint. `signed` holds what Sign wrote
// to the signed namespace; `hashes` is the job output Sign passed.
async function push(
  target: string,
  signed: Record<string, Buffer>,
  hashes: Record<string, string>,
  github: { verified?: boolean; passed?: boolean } = {},
  packages: readonly string[] = ["@quantile-co/factory"],
) {
  const root = mkdtempSync(join(tmpdir(), "factory-push-"));
  roots.push(root);
  const log = join(root, "calls.jsonl");
  writeFileSync(log, "");
  const store = join(root, "signed");
  for (const [path, bytes] of Object.entries(signed)) {
    mkdirSync(join(store, path, ".."), { recursive: true });
    writeFileSync(join(store, path), bytes);
  }
  const bin = join(root, "bin");
  mkdirSync(bin);
  const record = `require("node:fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify({ program: process.argv[1].split("/").pop(), args: process.argv.slice(2), tokens: ["GH_TOKEN", "NPM_TOKEN", "NODE_AUTH_TOKEN"].filter((name) => name in process.env), config: process.env.NPM_CONFIG_USERCONFIG && require("node:fs").readFileSync(process.env.NPM_CONFIG_USERCONFIG, "utf8") }) + "\\n");`;
  writeFileSync(
    join(bin, "nsc"),
    `#!${process.execPath}
${record}
const args = process.argv.slice(2).filter((arg, i, all) => arg !== "--keychain" && all[i - 1] !== "--keychain");
if (args[0] === "artifact" && args[1] === "download") {
  if (args.slice(4).join(" ") !== "--namespace signed") process.exit(82);
  require("node:fs").copyFileSync(${JSON.stringify(store)} + "/" + args[2], args[3]);
}
`,
    { mode: 0o755 },
  );
  writeFileSync(join(bin, "npm"), `#!${process.execPath}\n${record}\n`, {
    mode: 0o755,
  });
  // skopeo writes the pushed digest where --digestfile names.
  writeFileSync(
    join(bin, "skopeo"),
    `#!${process.execPath}
${record}
const args = process.argv.slice(2);
const fs = require("node:fs");
const auth = args.indexOf("--authfile");
if (args[0] === "login") fs.writeFileSync(args[auth + 1], "{}");
const at = args.indexOf("--digestfile");
if (at >= 0) require("node:fs").writeFileSync(args[at + 1], "sha256:${"b".repeat(64)}");
`,
    { mode: 0o755 },
  );
  const server = createServer((request, response) => {
    const url = request.url ?? "";
    const json = (body: unknown) => response.end(JSON.stringify(body));
    if (url.startsWith("/oidc"))
      json({
        value: `oidc-${new URL(url, "http://x").searchParams.get("audience")}`,
      });
    else if (request.headers.authorization !== "Bearer fixture-github-token")
      response.writeHead(401).end();
    else if (url === `/repos/quantile-co/factory/commits/${sha}`)
      json({ commit: { verification: { verified: github.verified ?? true } } });
    else if (
      url ===
      `/repos/quantile-co/factory/commits/${sha}/check-runs?check_name=All&status=completed`
    )
      json({
        check_runs: [
          { conclusion: github.passed === false ? "failure" : "success" },
        ],
      });
    else response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const child = spawn(
    "bun",
    [
      "--no-env-file",
      "--config=/dev/null",
      "--no-install",
      fileURLToPath(new URL("../../index.ts", import.meta.url)),
      "build",
      "push",
      target,
    ],
    {
      env: {
        ...process.env,
        RUNNER_TEMP: root,
        GITHUB_SHA: sha,
        GITHUB_RUN_ID: "1",
        GITHUB_WORKFLOW_REF:
          "quantile-co/factory/.github/workflows/build.yaml@refs/heads/main",
        GITHUB_WORKSPACE: root,
        GITHUB_REPOSITORY: "quantile-co/factory",
        GITHUB_REPOSITORY_OWNER: "quantile-co",
        GITHUB_STEP_SUMMARY: join(root, "summary.md"),
        GITHUB_API_URL: origin,
        GH_TOKEN: "fixture-github-token",
        NPM_TOKEN: "fixture-npm-token",
        NODE_AUTH_TOKEN: "fixture-node-token",
        ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/oidc?x=1`,
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: "fixture-request-token",
        QUANTILE_FACTORY_PUSH_HASHES: JSON.stringify(hashes),
        QUANTILE_FACTORY_NSC: join(bin, "nsc"),
        QUANTILE_FACTORY_NPM: join(bin, "npm"),
        QUANTILE_FACTORY_SKOPEO: join(bin, "skopeo"),
        QUANTILE_FACTORY_NPM_PACKAGES: JSON.stringify(packages),
        QUANTILE_FACTORY_NAMESPACE_TENANT: "tenant_fixture",
        QUANTILE_FACTORY_VERCEL_TEAM_ID: "team_fixture",
        QUANTILE_FACTORY_VERCEL_TEAM_SLUG: "acme",
        QUANTILE_FACTORY_VERCEL_PROJECT: "site",
      },
    },
  );
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  const status = await new Promise((resolve) => child.on("close", resolve));
  server.close();
  const calls = readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  return { status, output, calls };
}

function tarball(name: string, version: string): Buffer {
  const source = mkdtempSync(join(tmpdir(), "factory-push-pack-"));
  roots.push(source);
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

const file = "factory-9.8.7.tgz";
const path = `factory/push/${sha}/npm/${file}`;

it("stages the tarball Sign handed over with only the job's OIDC identity", async () => {
  const bytes = tarball("@quantile-co/factory", "9.8.7");
  const { status, output, calls } = await push(
    "npm",
    { [path]: bytes },
    { [`npm/${file}`]: digest(bytes) },
  );
  expect(status, output).toBe(0);
  expect(output).not.toMatch(/fixture-(github|npm|node)-token/);
  // Namespace accepts only the push-npm audience, which may read only Sign's
  // npm output, and npm gets no stored token or user config.
  expect(calls.map(({ program, args }) => [program, ...args])).toEqual([
    [
      "nsc",
      "auth",
      "exchange-oidc-token",
      "--keychain",
      "namespace-push-npm",
      "--tenant_id",
      "tenant_fixture",
      "--token",
      "oidc-namespace-push-npm",
      "--duration",
      "15m",
    ],
    [
      "nsc",
      "--keychain",
      "namespace-push-npm",
      "artifact",
      "download",
      path,
      expect.stringMatching(new RegExp(`/${file}$`)),
      "--namespace",
      "signed",
    ],
    [
      "npm",
      "stage",
      "publish",
      "--ignore-scripts",
      expect.stringMatching(new RegExp(`/${file}$`)),
    ],
  ]);
  expect(calls[2]).toMatchObject({ tokens: [], config: "" });
  // The work directory, with the tarball and keychain, is gone.
  expect(existsSync(calls[2].args.at(-1))).toBe(false);
});

it("stages every package's tarball, and none if one is wrong", async () => {
  const shared = tarball("@quantile-co/factory-shared", "0.8.0");
  const cli = tarball("@quantile-co/factory-cli", "0.8.0");
  const names = ["@quantile-co/factory-shared", "@quantile-co/factory-cli"];
  const signed = {
    [`factory/push/${sha}/npm/factory-shared-0.8.0.tgz`]: shared,
    [`factory/push/${sha}/npm/factory-cli-0.8.0.tgz`]: cli,
  };
  const hashes = {
    "npm/factory-shared-0.8.0.tgz": digest(shared),
    "npm/factory-cli-0.8.0.tgz": digest(cli),
  };
  const staged = await push("npm", signed, hashes, {}, names);
  expect(staged.status, staged.output).toBe(0);
  expect(
    staged.calls
      .filter(({ program }) => program === "npm")
      .map(({ args }) => args.at(-1).split("/").at(-1)),
  ).toEqual(
    expect.arrayContaining([
      "factory-cli-0.8.0.tgz",
      "factory-shared-0.8.0.tgz",
    ]),
  );
  expect(staged.calls.filter(({ program }) => program === "npm")).toHaveLength(
    2,
  );

  // Two versions of one package and none of the other: each tarball is
  // well formed, but the second package would not be staged.
  const older = tarball("@quantile-co/factory-shared", "0.7.9");
  const twice = await push(
    "npm",
    {
      [`factory/push/${sha}/npm/factory-shared-0.8.0.tgz`]: shared,
      [`factory/push/${sha}/npm/factory-shared-0.7.9.tgz`]: older,
    },
    {
      "npm/factory-shared-0.8.0.tgz": digest(shared),
      "npm/factory-shared-0.7.9.tgz": digest(older),
    },
    {},
    names,
  );
  expect(twice.status, twice.output).toBe(1);
  expect(twice.output).toContain("two tarballs of one package");
  expect(twice.calls.some(({ program }) => program === "npm")).toBe(false);
});

it.each([
  [
    "a tarball a branch replaced in the signed namespace",
    { bytes: tarball("@quantile-co/factory", "9.8.6") },
    "does not match the SHA-256 Sign passed",
  ],
  [
    "another package under the expected name",
    {
      bytes: tarball("@quantile-co/factory-other", "9.8.7"),
      hashed: true,
    },
    "holds @quantile-co/factory-other@9.8.7, not one of @quantile-co/factory",
  ],
  [
    "another version under the expected name",
    { bytes: tarball("@quantile-co/factory", "9.8.6"), hashed: true },
    "holds @quantile-co/factory@9.8.6",
  ],
  [
    "an unsigned commit",
    { github: { verified: false } },
    "is not a verified signed commit",
  ],
  [
    "a commit that hasn't passed All",
    { github: { passed: false } },
    "has not passed All",
  ],
  [
    "a tarball for no package",
    { extra: true },
    "handed over 2 npm tarballs for 1 packages",
  ],
] as const)(
  "refuses %s before staging",
  async (
    _case,
    fault: {
      bytes?: Buffer;
      hashed?: boolean;
      github?: { verified?: boolean; passed?: boolean };
      extra?: boolean;
    },
    reason: string,
  ) => {
    const good = tarball("@quantile-co/factory", "9.8.7");
    const served = fault.bytes ?? good;
    const { status, output, calls } = await push(
      "npm",
      {
        [path]: served,
        ...(fault.extra === true
          ? { [`factory/push/${sha}/npm/factory-9.8.8.tgz`]: good }
          : {}),
      },
      {
        [`npm/${file}`]: digest(fault.hashed === true ? served : good),
        ...(fault.extra === true
          ? { "npm/factory-9.8.8.tgz": digest(good) }
          : {}),
      },
      fault.github,
    );
    expect(status, output).toBe(1);
    expect(output).toContain(reason);
    expect(calls.some(({ program }) => program === "npm")).toBe(false);
  },
);

it("refuses an image a branch replaced before asking Vercel for a token", async () => {
  const image = Buffer.from("image bytes");
  const { status, output, calls } = await push(
    "vcr",
    { [`factory/push/${sha}/vcr/worker.image`]: Buffer.from("evil bytes") },
    { "vcr/worker.image": digest(image) },
  );
  expect(status, output).toBe(1);
  expect(output).toContain("does not match the SHA-256 Sign passed");
  expect(calls.map(({ program }) => program)).toEqual(["nsc"]);
});

it("pushes each public image Sign handed over to ghcr.io under the revision and latest", async () => {
  const image = Buffer.from("image bytes");
  const { status, output, calls } = await push(
    "ghcr",
    { [`factory/push/${sha}/ghcr/factory-web.image`]: image },
    { "ghcr/factory-web.image": digest(image) },
  );
  expect(status, output).toBe(0);
  expect(output).not.toMatch(/fixture-(github|npm|node)-token/);
  const skopeo = calls
    .filter(({ program }) => program === "skopeo")
    .map(({ args }) => args);
  // The job token logs in as the repository owner, read from stdin.
  expect(skopeo[0]).toEqual([
    "login",
    "--authfile",
    expect.stringMatching(/auth\.json$/),
    "--username",
    "quantile-co",
    "--password-stdin",
    "ghcr.io",
  ]);
  expect(
    skopeo
      .filter(([, , command]) => command === "copy")
      .map((args) => args.at(-1)),
  ).toEqual([
    `docker://ghcr.io/quantile-co/factory-web:${sha}`,
    "docker://ghcr.io/quantile-co/factory-web:latest",
  ]);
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
  async (_case, github, reason) => {
    const image = Buffer.from("image bytes");
    const { status, output, calls } = await push(
      "ghcr",
      { [`factory/push/${sha}/ghcr/factory-web.image`]: image },
      { "ghcr/factory-web.image": digest(image) },
      github,
    );
    expect(status, output).toBe(1);
    expect(output).toContain(reason);
    expect(calls).toEqual([]);
  },
);
