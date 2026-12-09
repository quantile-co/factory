#!/usr/bin/env node
// Stage one Factory release candidate on npm from a GitHub-hosted job:
//   node apps/github/stage.ts <github|namespace> <sha256 reported by Build>
// Build packed the package on Namespace without registry credentials, and the
// release job attached that tarball and its digest to a release tagged at the
// dispatched main commit. This verifies the tag, package, version and digest,
// then stages those exact bytes with the job's OIDC identity; it never
// rebuilds. A package maintainer approves the staged version on npm with 2FA.
// Node runs this file directly, so it imports only Node built-ins.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

interface Asset {
  name: string;
  url: string;
  digest?: string;
}
interface Manifest {
  name: string;
  version: string;
}

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`Missing ${name}`);
  return value;
}

async function stage(selection: string, expected: string): Promise<void> {
  if (selection !== "github" && selection !== "namespace")
    throw new Error(`Unknown package: ${selection}`);
  if (!/^[0-9a-f]{64}$/.test(expected))
    throw new Error("Expected Build's SHA-256 digest");
  const sha = required("GITHUB_SHA");
  const token = required("GH_TOKEN");
  const api = `${process.env.GITHUB_API_URL ?? "https://api.github.com"}/repos/${required("GITHUB_REPOSITORY")}`;
  const github = async (
    url: string,
    accept = "application/vnd.github+json",
  ) => {
    const response = await fetch(url, {
      headers: { accept, authorization: `Bearer ${token}` },
    });
    if (!response.ok)
      throw new Error(`GitHub returned ${response.status} for ${url}`);
    return response;
  };
  const download = async (url: string) =>
    Buffer.from(
      await (await github(url, "application/octet-stream")).arrayBuffer(),
    );

  // The checkout is the dispatched commit; its manifest names the candidate.
  // Every Factory package manifest names its package and version.
  const { name, version } = JSON.parse(
    readFileSync(`packages/${selection}/package.json`, "utf8"),
  ) as Manifest;
  const tag = `factory-${selection}-v${version}`;
  const file = `factory-${selection}-${version}.tgz`;
  const line = `${expected}  ${file}\n`;

  // GitHub's REST API documents both response shapes.
  const tagged = (await (await github(`${api}/commits/${tag}`)).json()) as {
    sha: string;
  };
  if (tagged.sha !== sha)
    throw new Error(`${tag} points at ${tagged.sha}, not ${sha}`);
  // Same documented shape as the commit above.
  const release = (await (
    await github(`${api}/releases/tags/${tag}`)
  ).json()) as { assets: Asset[]; draft: boolean };
  const { assets } = release;
  const names = assets.map((asset) => asset.name).sort();
  if (release.draft === true || names.join() !== `${file},${file}.sha256`)
    throw new Error(`Release ${tag} must hold only ${file} and its digest`);
  // The exact name check above guarantees both assets exist.
  const asset = (assetName: string) =>
    assets.find((entry) => entry.name === assetName) as Asset;
  const tarball = await download(asset(file).url);
  if (
    createHash("sha256").update(tarball).digest("hex") !== expected ||
    asset(file).digest !== `sha256:${expected}` ||
    (await download(asset(`${file}.sha256`).url)).toString() !== line
  )
    throw new Error(`Release ${tag} does not hold the tarball Build packed`);
  // npm requires the packed manifest to name the package and version.
  const packed = JSON.parse(
    execFileSync("tar", ["-xzOf", "-", "package/package.json"], {
      input: tarball,
      encoding: "utf8",
    }),
  ) as Manifest;
  if (packed.name !== name || packed.version !== version)
    throw new Error(
      `Tarball holds ${packed.name}@${packed.version}, not ${name}@${version}`,
    );

  // An empty user config leaves npm only the job's OIDC identity: no stored
  // token and no fallback. npm refuses unless the package trusts this
  // workflow, and a stage-only trust refuses anything but staging.
  const scratch = mkdtempSync(join(tmpdir(), "factory-stage-"));
  try {
    const config = join(scratch, "npmrc");
    writeFileSync(config, "");
    const path = join(scratch, file);
    writeFileSync(path, tarball);
    const environment: NodeJS.ProcessEnv = {
      ...process.env,
      NPM_CONFIG_USERCONFIG: config,
    };
    for (const variable of ["GH_TOKEN", "NPM_TOKEN", "NODE_AUTH_TOKEN"])
      delete environment[variable];
    console.log(`Staging ${name}@${version} (sha256 ${expected}) from ${sha}`);
    execFileSync("npm", ["stage", "publish", path], {
      cwd: scratch,
      env: environment,
      stdio: "inherit",
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

try {
  await stage(process.argv[2] ?? "", process.argv[3] ?? "");
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
