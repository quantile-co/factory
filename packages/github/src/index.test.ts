import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import {
  buildImage,
  CommandFailure,
  processRunner,
  publishNixCache,
} from "./index.ts";

it.each([undefined, "application"])(
  "builds, publishes and records the exact image receipt with layer=%s",
  async (layer) => {
    const directory = mkdtempSync(join(tmpdir(), "factory-image-"));
    const repository = "us-central1-docker.pkg.dev/example/images/service";
    const digest = `sha256:${"b".repeat(64)}`;
    const signal = new AbortController().signal;
    const options = {
      bucket: "example-tf-state",
      project: "example",
      repositoryId: "123",
      runId: "456",
      attempt: "1",
      source: "a".repeat(40),
      repository,
      installable: ".#service-image",
      directory,
      layer,
      signal,
    };
    const archive = `/nix/store/image-${options.runId}-${options.attempt}`;
    const upload = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const url = new URL(String(input));
        expect(url.origin + url.pathname).toBe(
          "https://storage.googleapis.com/upload/storage/v1/b/example-tf-state/o",
        );
        expect(Object.fromEntries(url.searchParams)).toEqual({
          uploadType: "media",
          name: "builds/123/456/1/build.json",
          ifGenerationMatch: "0",
          fields: "generation",
        });
        expect(init?.method).toBe("POST");
        expect(init?.signal).toBe(signal);
        expect(new Headers(init?.headers).get("authorization")).toBe(
          "Bearer fixture-token",
        );
        expect(JSON.parse(String(init?.body))).toEqual({
          ...(layer === undefined ? {} : { layer }),
          repositoryId: "123",
          runId: "456",
          attempt: "1",
          source: options.source,
          image: `${repository}@${digest}`,
        });
        return Response.json({ generation: "42" });
      });
    try {
      const result = await buildImage(
        options,
        async (program, args, execution) => {
          expect(program).toBe("nix");
          expect(args).toEqual([
            "build",
            options.installable,
            "--no-link",
            "--print-out-paths",
          ]);
          expect(execution?.signal).toBe(signal);
          return archive;
        },
        async (program, args, execution) => {
          expect(execution?.signal).toBe(signal);
          if (program === "gcloud" && args[0] === "auth")
            return "fixture-token";
          expect(program).toBe("skopeo");
          const outputPath = (flag: string) => {
            const index = args.indexOf(flag);
            expect(index).toBeGreaterThan(-1);
            const path = args[index + 1];
            expect(dirname(path)).toBe(directory);
            return path;
          };
          const authfile = outputPath("--authfile");
          if (args[0] === "login") {
            expect(execution?.input).toBe("fixture-token");
            expect(args.at(-1)).toBe("us-central1-docker.pkg.dev");
            expect(args).toContain("--password-stdin");
            writeFileSync(authfile, "{}");
          } else if (args[0] === "copy") {
            expect(lstatSync(authfile).mode & 0o777).toBe(0o600);
            expect(args.slice(-2)).toEqual([
              `docker-archive:${archive}`,
              `docker://${repository}:456-1`,
            ]);
            writeFileSync(outputPath("--digestfile"), digest);
          } else throw new Error("Unexpected command");
          return "";
        },
      );
      expect(result).toEqual({
        reference: "456/1/42",
        image: `${repository}@${digest}`,
      });
      expect(upload).toHaveBeenCalledOnce();
    } finally {
      upload.mockRestore();
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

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
  ["github", 17, 0],
  ["github", 0, 23],
  ["namespace", 0, 0],
] as const)(
  "Build isolates npm credentials (%s, pack=%i, stage=%i)",
  (npmPackage, packExit, stageExit) => {
    const temporary = mkdtempSync(join(tmpdir(), "factory-build-cli-"));
    try {
      const bin = join(temporary, "bin");
      mkdirSync(bin);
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
const fs = require("node:fs"), e = process.env, config = e.NPM_CONFIG_USERCONFIG;
fs.appendFileSync(e.TEST_BUILD_LOG, JSON.stringify({
  args: process.argv.slice(2), token: e.NPM_TOKEN, config,
  contents: config ? fs.readFileSync(config, "utf8") : undefined,
  mode: config ? fs.statSync(config).mode & 0o777 : undefined
}) + "\\n");
process.exit(Number(process.argv[3].endsWith(":pack") ? e.TEST_PACK_EXIT : e.TEST_STAGE_EXIT));
`,
      );
      chmodSync(pnpm, 0o755);
      writeFileSync(log, "");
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
            NPM_TOKEN: "fixture-credential",
            NPM_PACKAGE: npmPackage,
            NPM_CONFIG_USERCONFIG: "unapproved-config",
            TEST_BUILD_LOG: log,
            TEST_PACK_EXIT: String(packExit),
            TEST_STAGE_EXIT: String(stageExit),
          },
        },
      );
      expect(result.status, result.stderr + result.stdout).toBe(
        packExit || stageExit,
      );
      expect(result.stdout + result.stderr).not.toContain("fixture-credential");
      const calls = readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(calls[0].args).toEqual(["run", `${npmPackage}:pack`]);
      expect(calls[0].token).toBeUndefined();
      expect(calls[0].config).toBeUndefined();
      expect(calls).toHaveLength(packExit ? 1 : 2);
      if (!packExit) {
        expect(calls[1].args).toEqual(["run", `${npmPackage}:stage`]);
        expect(calls[1].token).toBe("fixture-credential");
        expect(calls[1].contents).toBe(
          `//registry.npmjs.org/:_authToken=\${NPM_TOKEN}\n`,
        );
        expect(calls[1].mode).toBe(0o600);
        expect(existsSync(calls[1].config)).toBe(false);
      }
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
    const running = processRunner({ PATH: dirname(process.execPath) })(
      process.execPath,
      [child],
      { signal: abort.signal, logFile: join(root, "private.log") },
    ).catch((error) => {
      settled = true;
      return error;
    });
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
