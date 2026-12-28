import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { RenovateUpgrader } from "./renovate-upgrader.ts";

let directory: string;

function renovate(body: string): string {
  const file = join(directory, "renovate");
  writeFileSync(file, `#!${process.execPath}\n${body}`);
  chmodSync(file, 0o755);
  return file;
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "factory-renovate-upgrader-"));
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

it("returns the log and status of a pass that wrote no report", async () => {
  const upgrader = new RenovateUpgrader({
    renovate: renovate(
      `require("node:fs").appendFileSync(process.env.LOG_FILE, process.env.GREETING + "\\n"); process.exit(3);`,
    ),
    directory,
    environment: { ...process.env, GREETING: "hello" },
  });
  expect(await upgrader.run({ name: "first" })).toEqual({
    status: 3,
    timedOut: false,
    log: "hello\n",
    report: undefined,
  });
});

it("stops a pass that runs past its time", async () => {
  const upgrader = new RenovateUpgrader({
    renovate: renovate("setTimeout(() => {}, 60_000);"),
    directory,
    environment: process.env,
    timeout: 100,
  });
  expect(await upgrader.run({ name: "first" })).toMatchObject({
    status: 1,
    timedOut: true,
  });
});
