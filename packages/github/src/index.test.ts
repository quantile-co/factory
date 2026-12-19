import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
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
