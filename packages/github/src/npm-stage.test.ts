import { execFileSync, spawn } from "node:child_process";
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
import { expect, it } from "vitest";

it.each([
  ["stages the released bytes", {}],
  ["rejects a tag at another commit", { tagSha: "f".repeat(40) }],
  ["rejects a draft release", { draft: true }],
  ["rejects an extra release asset", { extra: true }],
  ["rejects other bytes", { bytes: "other" }],
  ["rejects a mismatched asset digest", { digest: `sha256:${"0".repeat(64)}` }],
  ["rejects a mismatched digest file", { line: "tampered\n" }],
  ["rejects another version in the tarball", { packedVersion: "9.8.6" }],
  [
    "rejects another package in the tarball",
    { packedName: "@quantile-co/factory-github" },
  ],
] as const)(
  "Stage %s",
  async (
    _case,
    fault: {
      tagSha?: string;
      draft?: boolean;
      extra?: boolean;
      bytes?: string;
      digest?: string;
      line?: string;
      packedVersion?: string;
      packedName?: string;
    },
  ) => {
    const temporary = mkdtempSync(join(tmpdir(), "factory-stage-"));
    const sha = "a".repeat(40);
    const tag = "factory-v9.8.7";
    const file = "factory-9.8.7.tgz";
    try {
      const pack = (name: string, version: string) => {
        const source = join(temporary, `pack-${version}-${name.length}`);
        mkdirSync(join(source, "package"), { recursive: true });
        writeFileSync(
          join(source, "package", "package.json"),
          JSON.stringify({ name, version }),
        );
        return execFileSync("tar", ["-czf", "-", "-C", source, "package"]);
      };
      const packed = pack(
        fault.packedName ?? "@quantile-co/factory",
        fault.packedVersion ?? "9.8.7",
      );
      const expected = execFileSync("sha256sum", { input: packed })
        .toString()
        .slice(0, 64);
      const served =
        fault.bytes === undefined ? packed : Buffer.from(fault.bytes);
      const assets: Record<string, Buffer> = {
        [file]: served,
        [`${file}.sha256`]: Buffer.from(fault.line ?? `${expected}  ${file}\n`),
        ...(fault.extra === true ? { "notes.txt": Buffer.from("extra") } : {}),
      };
      let origin = "";
      const server = createServer((request, response) => {
        const url = request.url ?? "";
        const json = (body: unknown) => response.end(JSON.stringify(body));
        if (request.headers.authorization !== "Bearer fixture-github-token")
          response.writeHead(401).end();
        else if (url === `/repos/quantile-co/factory/commits/${tag}`)
          json({ sha: fault.tagSha ?? sha });
        else if (url === `/repos/quantile-co/factory/releases/tags/${tag}`)
          json({
            draft: fault.draft ?? false,
            assets: Object.entries(assets).map(([name, bytes]) => ({
              name,
              url: `${origin}/assets/${name}`,
              digest:
                name === file && fault.digest !== undefined
                  ? fault.digest
                  : `sha256:${execFileSync("sha256sum", { input: bytes }).toString().slice(0, 64)}`,
            })),
          });
        else if (
          url.startsWith("/assets/") &&
          request.headers.accept === "application/octet-stream"
        )
          response.end(assets[url.slice("/assets/".length)]);
        else response.writeHead(404).end();
      });
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      const bin = join(temporary, "bin");
      mkdirSync(bin);
      const log = join(temporary, "npm.json");
      writeFileSync(
        join(bin, "npm"),
        `#!${process.execPath}
const fs = require("node:fs"), e = process.env, args = process.argv.slice(2);
fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({
  args, cwd: process.cwd(), config: fs.readFileSync(e.NPM_CONFIG_USERCONFIG, "utf8"),
  tokens: ["GH_TOKEN", "GITHUB_TOKEN", "NPM_TOKEN", "NODE_AUTH_TOKEN"].filter((name) => name in e),
  sha256: require("node:crypto").createHash("sha256").update(fs.readFileSync(args[2])).digest("hex"),
}));
`,
        { mode: 0o755 },
      );
      const child = spawn(
        process.execPath,
        [
          fileURLToPath(new URL("npm-stage.ts", import.meta.url)),
          "@quantile-co/factory",
          tag,
          expected,
        ],
        {
          cwd: temporary,
          env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH}`,
            GITHUB_API_URL: origin,
            GITHUB_REPOSITORY: "quantile-co/factory",
            GITHUB_SHA: sha,
            GH_TOKEN: "fixture-github-token",
            NPM_TOKEN: "fixture-npm-token",
            NODE_AUTH_TOKEN: "fixture-node-token",
          },
        },
      );
      let output = "";
      child.stdout.on("data", (chunk) => (output += chunk));
      child.stderr.on("data", (chunk) => (output += chunk));
      const status = await new Promise((resolve) => child.on("close", resolve));
      server.close();
      expect(output).not.toMatch(/fixture-(github|npm|node)-token/);
      if (Object.keys(fault).length) {
        expect(status, output).toBe(1);
        expect(existsSync(log)).toBe(false);
        return;
      }
      expect(status, output).toBe(0);
      const npm = JSON.parse(readFileSync(log, "utf8"));
      expect(npm).toEqual({
        args: ["stage", "publish", join(npm.cwd, file)],
        cwd: npm.cwd,
        config: "",
        tokens: [],
        sha256: expected,
      });
      expect(existsSync(npm.cwd)).toBe(false);
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  },
);
