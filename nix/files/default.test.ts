import { execFileSync } from "node:child_process";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test } from "vitest";

interface FileEntry {
  source: string;
  mode: "seed" | "copy";
}

const script = fileURLToPath(new URL("files.sh", import.meta.url));

// Run files.sh the way factory-files does, throwing its error message.
function manageFiles(
  root: string,
  entries: Record<string, FileEntry>,
  action: string,
): void {
  const triples = Object.entries(entries).flatMap(([name, entry]) => [
    name,
    entry.mode,
    entry.source,
  ]);
  try {
    execFileSync("bash", [script, action, ...triples], {
      cwd: root,
      encoding: "utf8",
      stdio: "pipe",
    });
  } catch (error) {
    // execFileSync's error carries the script's stderr.
    throw new Error((error as { stderr: string }).stderr);
  }
}

const work = mkdtempSync(join(tmpdir(), "factory-files-"));
afterEach(() => rmSync(work, { recursive: true, force: true }));

function fixture() {
  const root = join(work, "repo");
  const source = join(work, "source");
  mkdirSync(root, { recursive: true });
  mkdirSync(source, { recursive: true });
  execFileSync("git", ["init", "-q", root]);
  return { root, source };
}

test("seed preserves edits, while copy restores changed regular files", () => {
  const { root, source } = fixture();
  const seed = join(source, "seed");
  const copy = join(source, "copy");
  writeFileSync(seed, "seed original\n");
  writeFileSync(copy, "copy original\n");
  const entries: Record<string, FileEntry> = {
    "seed.txt": { mode: "seed", source: seed },
    "copy.txt": { mode: "copy", source: copy },
  };
  manageFiles(root, entries, "write");
  execFileSync("git", ["add", "copy.txt"], { cwd: root });
  expect(() => manageFiles(root, entries, "check")).toThrow(
    /not checked in: seed\.txt/,
  );
  execFileSync("git", ["add", "seed.txt"], { cwd: root });
  writeFileSync(join(root, "seed.txt"), "user edit\n");
  writeFileSync(join(root, "copy.txt"), "manual edit\n");
  expect(() => manageFiles(root, entries, "check")).toThrow("copy.txt");
  manageFiles(root, entries, "write");
  manageFiles(root, entries, "check");
  expect(readFileSync(join(root, "seed.txt"), "utf8")).toBe("user edit\n");
  expect(readFileSync(join(root, "copy.txt"), "utf8")).toBe("copy original\n");
});

test("check catches indexed copy drift even after direnv refreshes the working tree", () => {
  const { root, source } = fixture();
  const expected = join(source, "config");
  writeFileSync(expected, "expected\n");
  const entries: Record<string, FileEntry> = {
    "config.txt": { mode: "copy", source: expected },
  };
  writeFileSync(join(root, "config.txt"), "committed drift\n");
  execFileSync("git", ["add", "config.txt"], { cwd: root });
  manageFiles(root, entries, "write");
  expect(readFileSync(join(root, "config.txt"), "utf8")).toBe("expected\n");
  expect(() => manageFiles(root, entries, "check")).toThrow("config.txt");
});

test("copy restores an executable bit lost in the working tree or the index", () => {
  const { root, source } = fixture();
  const hook = join(source, "hook");
  writeFileSync(hook, "#!/bin/sh\n");
  chmodSync(hook, 0o555);
  const entries: Record<string, FileEntry> = {
    "hook.sh": { mode: "copy", source: hook },
  };
  manageFiles(root, entries, "write");
  execFileSync("git", ["add", "hook.sh"], { cwd: root });
  manageFiles(root, entries, "check");
  chmodSync(join(root, "hook.sh"), 0o644);
  expect(() => manageFiles(root, entries, "check")).toThrow("hook.sh");
  manageFiles(root, entries, "write");
  expect(statSync(join(root, "hook.sh")).mode & 0o100).toBe(0o100);
  execFileSync("git", ["update-index", "--chmod=-x", "hook.sh"], { cwd: root });
  expect(() => manageFiles(root, entries, "check")).toThrow("hook.sh");
});

test("every copied directory member must be committed", () => {
  const { root, source } = fixture();
  const rules = join(source, "rules");
  mkdirSync(rules);
  writeFileSync(join(rules, "first.yaml"), "first\n");
  writeFileSync(join(rules, "second.yaml"), "second\n");
  const entries: Record<string, FileEntry> = {
    rules: { mode: "copy", source: rules },
  };
  manageFiles(root, entries, "write");
  execFileSync("git", ["add", "rules/first.yaml"], { cwd: root });
  expect(() => manageFiles(root, entries, "check")).toThrow("rules");
  execFileSync("git", ["add", "rules/second.yaml"], { cwd: root });
  manageFiles(root, entries, "check");
});

test("copies directories as regular files and detects nested drift", () => {
  const { root, source } = fixture();
  const rules = join(source, "rules");
  mkdirSync(rules);
  writeFileSync(join(rules, "rule.yaml"), "original\n");
  const entries: Record<string, FileEntry> = {
    rules: { mode: "copy", source: rules },
  };
  manageFiles(root, entries, "write");
  execFileSync("git", ["add", "rules"], { cwd: root });
  writeFileSync(join(root, "rules", "rule.yaml"), "edited\n");
  expect(() => manageFiles(root, entries, "check")).toThrow("rules");
  execFileSync("git", ["rm", "-f", "--cached", "rules/rule.yaml"], {
    cwd: root,
  });
  manageFiles(root, entries, "write");
  expect(() => manageFiles(root, entries, "check")).toThrow("not checked in");
});

test.each(["seed", "copy"] as const)(
  "%s refuses symlink destinations without modifying links or their targets",
  (mode) => {
    const { root, source } = fixture();
    const template = join(source, "template");
    const directory = join(source, "directory");
    mkdirSync(directory);
    writeFileSync(template, "original\n");
    writeFileSync(join(directory, "member"), "original\n");
    for (const link of ["/nix/store/missing-template", template, directory]) {
      const target = join(root, "config");
      symlinkSync(link, target);
      execFileSync("git", ["add", "config"], { cwd: root });
      const entries = { config: { mode, source: template } };
      for (const action of ["write", "check"]) {
        expect(() => manageFiles(root, entries, action)).toThrow(
          /Refusing .*symlink/,
        );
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

test.each(["", "/abs", "a/../b", "./a", "a//b", "a/", ".."])(
  "refuses the managed path %j",
  (name) => {
    const { root, source } = fixture();
    const file = join(source, "file");
    writeFileSync(file, "file\n");
    expect(() =>
      manageFiles(root, { [name]: { mode: "copy", source: file } }, "write"),
    ).toThrow("Invalid managed path");
  },
);

test("refuses to replace a file with a directory or write under a file", () => {
  const { root, source } = fixture();
  const rules = join(source, "rules");
  mkdirSync(rules);
  writeFileSync(join(rules, "rule.yaml"), "rule\n");
  writeFileSync(join(root, "rules"), "a file\n");
  expect(() =>
    manageFiles(root, { rules: { mode: "copy", source: rules } }, "write"),
  ).toThrow("Refusing to change file type");
  expect(() =>
    manageFiles(
      root,
      { "rules/rule.yaml": { mode: "copy", source: join(rules, "rule.yaml") } },
      "write",
    ),
  ).toThrow("Refusing non-directory parent");
  expect(readFileSync(join(root, "rules"), "utf8")).toBe("a file\n");
});
