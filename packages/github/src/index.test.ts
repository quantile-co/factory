import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { CommandFailure, processRunner, publishNixCache } from "./index.ts";

it("identifies the failed registry operation without exposing its arguments or output", async () => {
  const root = mkdtempSync(join(tmpdir(), "factory-registry-"));
  try {
    writeFileSync(
      join(root, "skopeo"),
      "#!/bin/sh\necho private >&2\nexit 17\n",
      {
        mode: 0o755,
      },
    );
    const run = processRunner({ PATH: root });
    for (const operation of ["login", "copy"]) {
      await expect(run("skopeo", [operation, "private"])).rejects.toMatchObject(
        {
          exitCode: 17,
          message: `skopeo ${operation} failed`,
        },
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("GitHub Test runs the ordinary test task without the signer's token request and forwards failure", () => {
  const root = mkdtempSync(join(tmpdir(), "factory-github-test-"));
  try {
    const pnpm = join(root, "pnpm");
    writeFileSync(
      pnpm,
      `#!${process.execPath}\nif (process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN) process.exit(80);\nprocess.exit(process.argv.slice(2).join(" ") === "run test" ? 17 : 81);\n`,
    );
    chmodSync(pnpm, 0o755);
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        fileURLToPath(new URL("../../../apps/github/cli.ts", import.meta.url)),
        "test",
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${root}:${process.env.PATH}`,
          NIX_CACHE_PROVIDER: "",
          ACTIONS_ID_TOKEN_REQUEST_TOKEN: "fixture-private",
        },
      },
    );
    expect(result.status, result.stderr).toBe(17);
    expect(result.stdout + result.stderr).not.toContain("fixture-private");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("loads the packed GitHub library with its published declarations and dependencies", () => {
  const root = mkdtempSync(join(tmpdir(), "factory-github-packed-"));
  try {
    const archive = join(root, "transport.tgz");
    execFileSync("pnpm", ["pack", "--out", archive], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      encoding: "utf8",
    });
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({
        private: true,
        dependencies: { "@quantile-co/factory-github": "file:transport.tgz" },
      }),
    );
    execFileSync(
      "pnpm",
      [
        "install",
        "--prefer-offline",
        "--ignore-scripts",
        "--no-frozen-lockfile",
      ],
      { cwd: root, stdio: "pipe" },
    );
    writeFileSync(
      join(root, "consumer.mts"),
      `
      import { build, type BuildOptions, type Execute } from "@quantile-co/factory-github";
      export function stage(opts: BuildOptions, run: Execute): Promise<string[]> {
        return build(opts, run);
      }
    `,
    );
    const modules = fileURLToPath(
      new URL("../../../node_modules/", import.meta.url),
    );
    execFileSync(
      join(modules, ".bin/tsc"),
      [
        "--strict",
        "--noEmit",
        "--module",
        "NodeNext",
        "--types",
        "node",
        "--typeRoots",
        join(modules, "@types"),
        "consumer.mts",
      ],
      { cwd: root },
    );
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        'import { build, processRunner, publishNixCache } from "@quantile-co/factory-github"; if ([build, processRunner, publishNixCache].some(value => typeof value !== "function")) process.exit(1);',
      ],
      { cwd: root, encoding: "utf8" },
    );
    expect(result.status, result.stderr).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("cache publication validates keys and removes its private scratch after success, failure or cancellation", async () => {
  const root = mkdtempSync(join(tmpdir(), "factory-nix-cache-"));
  try {
    for (const outcome of [
      "success",
      "failure",
      "cancelled",
      "mismatch",
    ] as const) {
      const abort = new AbortController();
      let keyFile = "";
      const options = {
        scratchDirectory: root,
        privateKey: "fixture-private",
        publicKey: "fixture-public",
        signal: abort.signal,
      };
      const running = publishNixCache(
        options,
        async (program, args, execution) => {
          expect(program).toBe("nix");
          expect(execution?.signal).toBe(abort.signal);
          if (args[0] === "key") {
            expect(execution?.input).toBe("fixture-private\n");
            return outcome === "mismatch" ? "other-public" : "fixture-public";
          }
          if (args[0] === "path-info") {
            expect(args).toEqual(["path-info", "--all"]);
            return "/nix/store/restored\n/nix/store/built";
          }
          expect(args.slice(0, 3)).toEqual(["copy", "--stdin", "--to"]);
          keyFile = new URL(args[3]).searchParams.get("secret-key") ?? "";
          expect(readFileSync(keyFile, "utf8")).toBe("fixture-private\n");
          expect(lstatSync(keyFile).mode & 0o777).toBe(0o600);
          expect(lstatSync(dirname(keyFile)).mode & 0o777).toBe(0o700);
          expect(execution?.input).toBe(
            "/nix/store/restored\n/nix/store/built\n",
          );
          if (outcome === "failure")
            throw new CommandFailure(17, "copy failed");
          if (outcome === "cancelled") {
            abort.abort();
            throw new CommandFailure(130, "Command cancelled");
          }
          return "";
        },
      );
      if (outcome === "success") await running;
      else
        await expect(running).rejects.toThrow(
          outcome === "mismatch"
            ? "keys do not match"
            : outcome === "failure"
              ? "copy failed"
              : "Command cancelled",
        );
      if (outcome === "mismatch") expect(keyFile).toBe("");
      else expect(existsSync(dirname(keyFile))).toBe(false);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.each([
  ["github", 0],
  ["namespace", 0],
  ["github", 17],
] as const)(
  "Build packs %s without npm credentials and reports the digest (pack=%i)",
  (npmPackage, packExit) => {
    const temporary = mkdtempSync(join(tmpdir(), "factory-build-cli-"));
    try {
      const bin = join(temporary, "bin");
      mkdirSync(bin);
      mkdirSync(join(temporary, "packages", npmPackage), { recursive: true });
      writeFileSync(
        join(temporary, "packages", npmPackage, "package.json"),
        JSON.stringify({ version: "9.8.7" }),
      );
      // A stale tarball from an earlier run must not reach the release.
      mkdirSync(join(temporary, "dist", "npm"), { recursive: true });
      writeFileSync(join(temporary, "dist", "npm", "stale.tgz"), "stale");
      const log = join(temporary, "calls");
      const git = join(bin, "git");
      writeFileSync(
        git,
        `#!${process.execPath}
const args = process.argv.slice(2).join(" ");
if (args === "rev-parse --show-toplevel") console.log(${JSON.stringify(temporary)});
else if (args !== "diff --exit-code HEAD") process.exit(80);
`,
      );
      chmodSync(git, 0o755);
      const pnpm = join(bin, "pnpm");
      writeFileSync(
        pnpm,
        `#!${process.execPath}
const fs = require("node:fs"), e = process.env;
fs.appendFileSync(e.TEST_BUILD_LOG, JSON.stringify({
  args: process.argv.slice(2), cwd: process.cwd(),
  credentials: Object.keys(e).filter((name) => /^(NPM_TOKEN|NODE_AUTH_TOKEN|NPM_CONFIG_USERCONFIG)$/i.test(name))
}) + "\\n");
if (e.TEST_PACK_EXIT !== "0") process.exit(Number(e.TEST_PACK_EXIT));
fs.mkdirSync("dist/npm", { recursive: true });
fs.writeFileSync("dist/npm/factory-${npmPackage}-9.8.7.tgz", "packed bytes");
`,
      );
      chmodSync(pnpm, 0o755);
      writeFileSync(log, "");
      const output = join(temporary, "github-output");
      writeFileSync(output, "earlier=kept\n");
      const result = spawnSync(
        process.execPath,
        [
          "--import",
          "tsx",
          fileURLToPath(
            new URL("../../../apps/github/cli.ts", import.meta.url),
          ),
          "build",
        ],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH}`,
            NPM_PACKAGE: npmPackage,
            GITHUB_OUTPUT: output,
            TEST_BUILD_LOG: log,
            TEST_PACK_EXIT: String(packExit),
          },
        },
      );
      expect(result.status, result.stderr + result.stdout).toBe(packExit);
      const calls = readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(calls).toEqual([
        {
          args: ["run", `${npmPackage}:pack`],
          cwd: temporary,
          credentials: [],
        },
      ]);
      const file = `factory-${npmPackage}-9.8.7.tgz`;
      // sha256("packed bytes"), computed independently with sha256sum.
      const sha256 =
        "3fec6560dab8767aa346a99d67fefbffa29f48370837460f5a754faa33d82b9a";
      if (packExit) {
        expect(readFileSync(output, "utf8")).toBe("earlier=kept\n");
        return;
      }
      expect(readdirSync(join(temporary, "dist", "npm")).sort()).toEqual([
        file,
        `${file}.sha256`,
      ]);
      expect(
        readFileSync(join(temporary, "dist", "npm", `${file}.sha256`), "utf8"),
      ).toBe(`${sha256}  ${file}\n`);
      expect(readFileSync(output, "utf8")).toBe(
        `earlier=kept\ntag=factory-${npmPackage}-v9.8.7\nfile=${file}\nsha256=${sha256}\n`,
      );
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  },
);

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
    { packedName: "@quantile-co/factory-namespace" },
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
    const tag = "factory-github-v9.8.7";
    const file = "factory-github-9.8.7.tgz";
    try {
      mkdirSync(join(temporary, "packages", "github"), { recursive: true });
      writeFileSync(
        join(temporary, "packages", "github", "package.json"),
        JSON.stringify({
          name: "@quantile-co/factory-github",
          version: "9.8.7",
        }),
      );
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
        fault.packedName ?? "@quantile-co/factory-github",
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
          fileURLToPath(
            new URL("../../../apps/github/stage.ts", import.meta.url),
          ),
          "github",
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

it("cancellation waits for process close and terminates owned wrapper descendants", async () => {
  const root = mkdtempSync(join(tmpdir(), "factory-workflow-cancel-"));
  try {
    const ready = join(root, "ready"),
      closed = join(root, "closed"),
      late = join(root, "late");
    const grandchild = join(root, "grandchild.cjs");
    writeFileSync(
      grandchild,
      `const fs=require("node:fs");process.on("SIGTERM",()=>{});setTimeout(()=>fs.writeFileSync(${JSON.stringify(late)},"escaped"),700);`,
    );
    const child = join(root, "child.cjs");
    writeFileSync(
      child,
      `const fs=require("node:fs"),{spawn}=require("node:child_process");process.on("SIGTERM",()=>setTimeout(()=>{fs.writeFileSync(${JSON.stringify(closed)},"closed");process.exit(7)},250));spawn(process.execPath,[${JSON.stringify(grandchild)}],{stdio:"ignore"});fs.writeFileSync(${JSON.stringify(ready)},"ready");setInterval(()=>{},1000);`,
    );
    const abort = new AbortController();
    let settled = false;
    const running = (async () => {
      try {
        return await processRunner({ PATH: dirname(process.execPath) })(
          process.execPath,
          [child],
          { signal: abort.signal, logFile: join(root, "private.log") },
        );
      } catch (error: unknown) {
        return error;
      } finally {
        settled = true;
      }
    })();
    for (let i = 0; i < 100 && !existsSync(ready); i++) await delay(10);
    expect(existsSync(ready)).toBe(true);
    abort.abort();
    await delay(75);
    expect(settled).toBe(false);
    expect(existsSync(closed)).toBe(false);
    expect(await running).toMatchObject({ exitCode: 7 });
    expect(readFileSync(closed, "utf8")).toBe("closed");
    await delay(600);
    expect(existsSync(late)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
