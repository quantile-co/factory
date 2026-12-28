import { execFileSync } from "node:child_process";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { check } from "../services/check.ts";
import { write } from "../services/write.ts";
import type { FileEntry } from "../types/manifest.ts";
import { NodeWorkspace } from "./node-workspace.ts";

type Entries = Readonly<Record<string, Omit<FileEntry, "name">>>;

let work: string;
let root: string;
let source: string;

// Write or check entries as a manifest, the way `factory files` does.
function manageFiles(entries: Entries, action: "write" | "check"): void {
  const manifest = Object.entries(entries).map(([name, entry]) => ({
    name,
    ...entry,
  }));
  (action === "write" ? write : check)(new NodeWorkspace(root), manifest);
}

function git(...args: readonly string[]): void {
  execFileSync("git", args, { cwd: root });
}

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "factory-files-"));
  root = join(work, "repo");
  source = join(work, "source");
  mkdirSync(root);
  mkdirSync(source);
  execFileSync("git", ["init", "-q", root]);
});

afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

it("seed preserves edits, while copy restores changed regular files", () => {
  const seed = join(source, "seed");
  const copy = join(source, "copy");
  writeFileSync(seed, "seed original\n");
  writeFileSync(copy, "copy original\n");
  const entries: Entries = {
    "seed.txt": { mode: "seed", source: seed },
    "copy.txt": { mode: "copy", source: copy },
  };
  manageFiles(entries, "write");
  git("add", "copy.txt");
  expect(() => {
    manageFiles(entries, "check");
  }).toThrow(/not checked in: seed\.txt/u);
  git("add", "seed.txt");
  writeFileSync(join(root, "seed.txt"), "user edit\n");
  writeFileSync(join(root, "copy.txt"), "manual edit\n");
  expect(() => {
    manageFiles(entries, "check");
  }).toThrow("copy.txt");
  manageFiles(entries, "write");
  manageFiles(entries, "check");
  expect(readFileSync(join(root, "seed.txt"), "utf8")).toBe("user edit\n");
  expect(readFileSync(join(root, "copy.txt"), "utf8")).toBe("copy original\n");
});

it("check catches indexed copy drift even after direnv refreshes the working tree", () => {
  const expected = join(source, "config");
  writeFileSync(expected, "expected\n");
  const entries: Entries = {
    "config.txt": { mode: "copy", source: expected },
  };
  writeFileSync(join(root, "config.txt"), "committed drift\n");
  git("add", "config.txt");
  manageFiles(entries, "write");
  expect(readFileSync(join(root, "config.txt"), "utf8")).toBe("expected\n");
  expect(() => {
    manageFiles(entries, "check");
  }).toThrow("config.txt");
});

it("copy restores an executable bit lost in the working tree or the index", () => {
  const hook = join(source, "hook");
  writeFileSync(hook, "#!/bin/sh\n");
  chmodSync(hook, 0o555);
  const entries: Entries = { "hook.sh": { mode: "copy", source: hook } };
  manageFiles(entries, "write");
  // The store's files are read-only; the copy is the repository's to edit.
  expect(statSync(join(root, "hook.sh")).mode & 0o200).toBe(0o200);
  git("add", "hook.sh");
  manageFiles(entries, "check");
  chmodSync(join(root, "hook.sh"), 0o644);
  expect(() => {
    manageFiles(entries, "check");
  }).toThrow("hook.sh");
  manageFiles(entries, "write");
  expect(statSync(join(root, "hook.sh")).mode & 0o100).toBe(0o100);
  git("update-index", "--chmod=-x", "hook.sh");
  expect(() => {
    manageFiles(entries, "check");
  }).toThrow("hook.sh");
});

it("every copied directory member must be committed", () => {
  const rules = join(source, "rules");
  mkdirSync(rules);
  writeFileSync(join(rules, "first.yaml"), "first\n");
  writeFileSync(join(rules, "second.yaml"), "second\n");
  const entries: Entries = { rules: { mode: "copy", source: rules } };
  manageFiles(entries, "write");
  git("add", "rules/first.yaml");
  expect(() => {
    manageFiles(entries, "check");
  }).toThrow("rules");
  git("add", "rules/second.yaml");
  manageFiles(entries, "check");
});

it("copies directories as regular files and detects nested drift", () => {
  const rules = join(source, "rules");
  mkdirSync(join(rules, "nested"), { recursive: true });
  writeFileSync(join(rules, "rule.yaml"), "original\n");
  writeFileSync(join(rules, "nested", "deep.yaml"), "deep\n");
  // The store may link one file to another; the copy holds its bytes.
  symlinkSync(join(rules, "rule.yaml"), join(rules, "linked.yaml"));
  const entries: Entries = {
    "config/rules": { mode: "copy", source: rules },
  };
  manageFiles(entries, "write");
  expect(lstatSync(join(root, "config/rules/linked.yaml")).isFile()).toBe(true);
  git("add", "config/rules");
  manageFiles(entries, "check");
  writeFileSync(join(root, "config/rules/nested/deep.yaml"), "edited\n");
  writeFileSync(join(root, "config/rules/extra.yaml"), "extra\n");
  expect(() => {
    manageFiles(entries, "check");
  }).toThrow("config/rules");
  git("rm", "-q", "-f", "--cached", "-r", "config/rules");
  manageFiles(entries, "write");
  // The write leaves exactly the source's files, and no staging directory.
  expect(readdirSync(join(root, "config/rules")).sort()).toEqual([
    "linked.yaml",
    "nested",
    "rule.yaml",
  ]);
  expect(readdirSync(join(root, "config"))).toEqual(["rules"]);
  expect(() => {
    manageFiles(entries, "check");
  }).toThrow("not checked in");
});

it.each(["seed", "copy"] as const)(
  "%s refuses symlink destinations without modifying links or their targets",
  (mode) => {
    const template = join(source, "template");
    const directory = join(source, "directory");
    mkdirSync(directory);
    writeFileSync(template, "original\n");
    writeFileSync(join(directory, "member"), "original\n");
    for (const link of ["/nix/store/missing-template", template, directory]) {
      const target = join(root, "config");
      symlinkSync(link, target);
      git("add", "config");
      const entries: Entries = { config: { mode, source: template } };
      for (const action of ["write", "check"] as const) {
        expect(() => {
          manageFiles(entries, action);
        }).toThrow(/Refusing .*symlink/u);
        expect(lstatSync(target).isSymbolicLink()).toBe(true);
        expect(readlinkSync(target)).toBe(link);
        expect(readFileSync(template, "utf8")).toBe("original\n");
        expect(readFileSync(join(directory, "member"), "utf8")).toBe(
          "original\n",
        );
      }
      rmSync(target);
    }
  },
);

it("refuses to replace a file with a directory or write under a file", () => {
  const rules = join(source, "rules");
  mkdirSync(rules);
  writeFileSync(join(rules, "rule.yaml"), "rule\n");
  writeFileSync(join(root, "rules"), "a file\n");
  expect(() => {
    manageFiles({ rules: { mode: "copy", source: rules } }, "write");
  }).toThrow("Refusing to change file type");
  expect(() => {
    manageFiles(
      { "rules/rule.yaml": { mode: "copy", source: join(rules, "rule.yaml") } },
      "write",
    );
  }).toThrow("Refusing non-directory parent");
  expect(readFileSync(join(root, "rules"), "utf8")).toBe("a file\n");
});

it("check needs a Git work tree", () => {
  const outside = join(work, "outside");
  mkdirSync(outside);
  expect(() => {
    check(new NodeWorkspace(outside), []);
  }).toThrow("is not in a Git work tree");
});
