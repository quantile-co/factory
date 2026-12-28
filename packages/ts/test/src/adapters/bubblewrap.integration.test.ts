import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { ProcessTool } from "@quantile-co/factory-runner/adapters/process-tool.ts";
import { afterEach, beforeEach, expect, it } from "vitest";
import { Bubblewrap } from "./bubblewrap.ts";

// Bubblewrap is a Linux program, and some runners forbid the kernel
// namespaces it is made of.
const sandboxes =
  spawnSync("bwrap", ["--ro-bind", "/", "/", "true"]).status === 0;

let root: string;
let outside: string;
let sandbox: Bubblewrap;

/** Run a shell line in the sandbox and return its exit code. */
function shell(line: string): number {
  return sandbox.capture("sh", ["-c", line]).status;
}

beforeEach(() => {
  root = mkdtempSync(join(homedir(), ".factory-bubblewrap-"));
  outside = mkdtempSync(join(tmpdir(), "factory-bubblewrap-"));
  mkdirSync(join(root, "src"));
  sandbox = new Bubblewrap(new ProcessTool(root, process.env), root);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

it.runIf(sandboxes)(
  "lets a command write the out folder and nothing else on the disk",
  () => {
    expect(shell("echo report > out/report 2>/dev/null")).toBe(0);
    expect(readFileSync(join(root, "out", "report"), "utf8")).toBe("report\n");
    expect(shell("echo changed > src/code 2>/dev/null")).not.toBe(0);
    expect(shell(`rm -r ${root}/src 2>/dev/null`)).not.toBe(0);
    expect(existsSync(join(root, "src"))).toBe(true);
    expect(
      shell(`echo key > ${homedir()}/.factory-bubblewrap 2>/dev/null`),
    ).not.toBe(0);
  },
);

it.runIf(sandboxes)(
  "gives a command its own empty /tmp and home directory",
  () => {
    // What the command writes there is gone when it ends.
    expect(shell(`echo scratch > ${outside}/scratch 2>/dev/null`)).not.toBe(0);
    expect(shell('echo scratch > /tmp/scratch && echo key > "$HOME/key"')).toBe(
      0,
    );
    expect(existsSync("/tmp/scratch")).toBe(false);
    expect(existsSync(join(outside, "scratch"))).toBe(false);
    expect(sandbox.read("sh", ["-c", 'printf %s "$HOME"'])).toBe("/tmp/home");
  },
);

it.runIf(sandboxes)(
  "runs a command in the directory it is given, and fails as the command does",
  () => {
    expect(sandbox.read("pwd", [], { cwd: join(root, "src") })).toBe(
      `${join(root, "src")}\n`,
    );
    expect(() => {
      sandbox.run("sh", ["-c", "exit 7"]);
    }).toThrow(expect.objectContaining({ exitCode: 7 }));
  },
);

it.runIf(sandboxes)("leaves a command no network but its own loopback", () => {
  // Two header lines, then one line for each network interface.
  const interfaces = sandbox
    .read("cat", ["/proc/net/dev"])
    .trim()
    .split("\n")
    .slice(2)
    .map((line) => line.split(":")[0]?.trim());
  expect(interfaces).toEqual(["lo"]);
});
