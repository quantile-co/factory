// A GitHub Actions job on a Namespace runner, for tests: the variables
// GitHub sets, an OIDC token endpoint, and an nsc that keeps artifacts and
// Vault objects in files under one directory.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";

// nsc never sees the job's OIDC request, so the fake fails if it does.
const nsc = `
const fs = require("node:fs");
const path = require("node:path");
const root = process.env.FAKE_NAMESPACE;
if (process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN) process.exit(80);
let args = process.argv.slice(2);
let keychain = "";
if (args[0] === "--keychain") [, keychain, ...args] = args;
const flag = (name) => args[args.indexOf(name) + 1];
fs.appendFileSync(
  path.join(root, "nsc-calls"),
  (keychain === "" ? "" : "as " + keychain + ": ") +
    args.join(" ").replaceAll(process.env.TMPDIR, "$WORK").replaceAll(root, "$ROOT") + "\\n",
);
const command = args.slice(0, 2).join(" ");
if (command === "artifact upload") {
  const blob = path.join(root, "artifacts", flag("--namespace"), args[3]);
  fs.mkdirSync(path.dirname(blob), { recursive: true });
  fs.copyFileSync(args[2], blob);
} else if (command === "artifact download") {
  const blob = path.join(root, "artifacts", flag("--namespace"), args[2]);
  if (!fs.existsSync(blob)) {
    console.error("artifact " + args[2] + " not found in namespace");
    process.exit(1);
  }
  fs.copyFileSync(blob, args[3]);
} else if (command === "auth exchange-oidc-token") {
  if (!flag("--token").startsWith("oidc for " + flag("--keychain"))) process.exit(81);
} else if (command === "vault export") {
  const object = /^VALUE=(.+)$/m.exec(fs.readFileSync(flag("--envdef"), "utf8"))[1];
  const secret = path.join(root, "vault", object);
  const exported = path.join(process.env.TMPDIR, "exported-" + keychain);
  fs.writeFileSync(exported, "VALUE=" + (fs.existsSync(secret) ? fs.readFileSync(secret, "utf8") : "") + "\\n");
  console.log("Exported to:\\n" + exported);
} else if (command === "cache turborepo") {
  console.log(JSON.stringify({ api: process.env.FAKE_TURBO_API ?? "http://127.0.0.1:9", team: "main", token: "nsct_fixture" }));
} else {
  process.exit(86);
}
`;

export interface FakeNamespaceJob {
  /** The job's environment: pass it to `workflowEnv`. */
  readonly environment: NodeJS.ProcessEnv;
  /** Each nsc call, with the job's directories as `$WORK` and `$ROOT`. */
  readonly calls: () => string[];
  /** Where the blob `key` of `area` is kept. */
  readonly artifact: (area: "signed" | "unsigned", key: string) => string;
  /** Store `secret` as the Vault object `object`. */
  readonly secret: (object: string, secret: string) => void;
  /** The job outputs set so far. */
  readonly outputs: () => Record<string, string>;
  /** Stop the OIDC token endpoint. */
  readonly close: () => Promise<void>;
}

/**
 * A job of `workflow` whose files are all under `root`, an existing empty
 * directory, with `settings` added to its environment.
 */
export async function fakeNamespaceJob(
  root: string,
  workflow: string,
  settings: Readonly<NodeJS.ProcessEnv> = {},
): Promise<FakeNamespaceJob> {
  const bin = join(root, "bin");
  mkdirSync(bin);
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  writeFileSync(join(bin, "nsc"), `#!${process.execPath}\n${nsc}`);
  chmodSync(join(bin, "nsc"), 0o755);
  writeFileSync(join(root, "nsc-calls"), "");
  writeFileSync(join(root, "output"), "");
  writeFileSync(join(root, "summary"), "");
  // GitHub's OIDC endpoint: a token that names the audience it is for.
  const server = createServer((request, response) => {
    const audience = new URL(
      request.url ?? "/",
      "http://127.0.0.1",
    ).searchParams.get("audience");
    response.statusCode =
      request.headers.authorization === "bearer github-request" ? 200 : 401;
    response.end(
      JSON.stringify({
        value: `oidc for ${audience ?? "the default audience"}`,
      }),
    );
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("The OIDC endpoint has no port");
  return {
    environment: {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: root,
      RUNNER_TEMP: root,
      GITHUB_REPOSITORY: "quantile-co/factory",
      GITHUB_REPOSITORY_OWNER: "quantile-co",
      GITHUB_RUN_ID: "1",
      GITHUB_SHA: "a".repeat(40),
      GITHUB_WORKFLOW_REF: `quantile-co/factory/.github/workflows/${workflow}.yaml@refs/heads/main`,
      GITHUB_WORKSPACE: workspace,
      GITHUB_OUTPUT: join(root, "output"),
      GITHUB_STEP_SUMMARY: join(root, "summary"),
      ACTIONS_ID_TOKEN_REQUEST_URL: `http://127.0.0.1:${address.port}/token`,
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: "github-request",
      QUANTILE_FACTORY_NSC: join(bin, "nsc"),
      QUANTILE_FACTORY_NAMESPACE_TENANT: "tenant_fixture",
      FAKE_NAMESPACE: root,
      ...settings,
    },
    calls: () =>
      readFileSync(join(root, "nsc-calls"), "utf8").split("\n").filter(Boolean),
    artifact: (area, key) => {
      const blob = join(root, "artifacts", area, key);
      mkdirSync(dirname(blob), { recursive: true });
      return blob;
    },
    secret: (object, secret) => {
      mkdirSync(join(root, "vault"), { recursive: true });
      writeFileSync(join(root, "vault", object), secret);
    },
    outputs: () =>
      Object.fromEntries(
        readFileSync(join(root, "output"), "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => {
            const separator = line.indexOf("=");
            return [line.slice(0, separator), line.slice(separator + 1)];
          }),
      ),
    close: async () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
}
