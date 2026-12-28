import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it } from "vitest";
import type { Identity } from "../types/identity.ts";
import { ProcessRunner, processExecute } from "./process-runner.ts";

const identity: Identity = {
  repository: "quantile-co/factory",
  owner: "quantile-co",
  run: "1",
  commit: "0".repeat(40),
  workflow: "check",
  workspace: "/workspace",
  token: async () => "token",
};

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
    const run = processExecute({ PATH: root });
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
        return await processExecute({ PATH: dirname(process.execPath) })(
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

it("sets hooks up in order, gives the job their environment without the OIDC request, and tears them down in reverse even when it fails", async () => {
  const events: string[] = [];
  const runner = new ProcessRunner({
    identity,
    work: tmpdir(),
    environment: {
      BASE: "1",
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request",
      ACTIONS_ID_TOKEN_REQUEST_URL: "http://127.0.0.1:9/token",
    },
    login: async () => Promise.reject(new Error("no login")),
    output: () => undefined,
    summary: () => undefined,
    mask: () => undefined,
  });
  const hook = (name: string) => ({
    setup: async (env: Readonly<NodeJS.ProcessEnv>) => {
      events.push(`setup ${name} ${env.FIRST ?? "-"}`);
      return {
        env: { [name]: name },
        teardown: async () => {
          events.push(`teardown ${name}`);
        },
      };
    },
  });
  await expect(
    runner.run([hook("FIRST"), hook("SECOND")], async (env) => {
      expect(env).toMatchObject({
        BASE: "1",
        FIRST: "FIRST",
        SECOND: "SECOND",
      });
      expect(env.ACTIONS_ID_TOKEN_REQUEST_TOKEN).toBeUndefined();
      expect(env.ACTIONS_ID_TOKEN_REQUEST_URL).toBeUndefined();
      throw new Error("Job failed");
    }),
  ).rejects.toThrow("Job failed");
  expect(events).toEqual([
    "setup FIRST -",
    "setup SECOND FIRST",
    "teardown SECOND",
    "teardown FIRST",
  ]);
});
