import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { filesCommand, managedFiles } from "./files-command.ts";

const home = process.cwd();
let work: string;
let root: string;
let manifest: string;

// `factory files <args>`, run from the repository's `sub` directory.
function files(...args: readonly string[]): void {
  filesCommand
    .exitOverride()
    .configureOutput({ writeErr: () => {} })
    .parse(args, { from: "user" });
}

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "factory-files-command-"));
  root = join(work, "repo");
  mkdirSync(join(root, "sub"), { recursive: true });
  execFileSync("git", ["init", "-q", root]);
  const source = join(work, "source");
  writeFileSync(source, "managed\n");
  manifest = join(work, "manifest.json");
  writeFileSync(
    manifest,
    JSON.stringify([{ name: "managed.txt", mode: "copy", source }]),
  );
  process.chdir(join(root, "sub"));
});

afterEach(() => {
  process.chdir(home);
  vi.unstubAllEnvs();
  rmSync(work, { recursive: true, force: true });
});

it("writes into the directory it runs in and checks the repository's root", () => {
  files("write", "--manifest", manifest);
  expect(readFileSync(join(root, "sub/managed.txt"), "utf8")).toBe("managed\n");
  expect(() => {
    files("check", "--manifest", manifest);
  }).toThrow("Managed files are not checked in: managed.txt");
  process.chdir(root);
  files("write", "--manifest", manifest);
  execFileSync("git", ["add", "managed.txt"], { cwd: root });
  process.chdir(join(root, "sub"));
  files("check", "--manifest", manifest);
  writeFileSync(join(root, "managed.txt"), "edited\n");
  expect(() => {
    files("check", "--manifest", manifest);
  }).toThrow("Copied files differ from fresh copies: managed.txt");
});

it("names the manifest it cannot read and accepts only write and check", () => {
  const missing = join(work, "missing.json");
  expect(() => {
    files("write", "--manifest", missing);
  }).toThrow(`Cannot read the managed-file manifest ${missing}`);
  expect(() => {
    files("remove", "--manifest", manifest);
  }).toThrow("expected write or check");
});

it("gives factory check a files check only inside the dev shell", () => {
  vi.stubEnv("QUANTILE_FACTORY_FILES", undefined);
  expect(managedFiles()).toBeUndefined();
  vi.stubEnv("QUANTILE_FACTORY_FILES", "");
  expect(managedFiles()).toBeUndefined();
  vi.stubEnv("QUANTILE_FACTORY_FILES", manifest);
  const check = managedFiles();
  expect(() => check?.(root)).toThrow("not checked in: managed.txt");
  writeFileSync(join(root, "managed.txt"), "managed\n");
  execFileSync("git", ["add", "managed.txt"], { cwd: root });
  check?.(root);
  expect(check).toBeDefined();
});
