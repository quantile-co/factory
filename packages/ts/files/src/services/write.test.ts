import { expect, it } from "vitest";
import {
  executable,
  FakeWorkspace,
  file,
  symlink,
} from "../adapters/fakes/fake-workspace.ts";
import { write } from "./write.ts";

it("writes a missing seed once and then leaves the repository's edits alone", () => {
  const workspace = new FakeWorkspace().put({ "/store/seed": file("seed\n") });
  const manifest = [
    { name: "docs/seed.txt", mode: "seed", source: "/store/seed" },
  ] as const;
  write(workspace, manifest);
  expect(workspace.text("docs/seed.txt")).toBe("seed\n");
  workspace.put({ "docs/seed.txt": file("user edit\n") });
  write(workspace, manifest);
  expect(workspace.text("docs/seed.txt")).toBe("user edit\n");
  expect(workspace.copied).toEqual(["docs/seed.txt"]);
});

it("restores a copy whose bytes or executable bit changed, and only then", () => {
  const workspace = new FakeWorkspace().put({
    "/store/hook": executable("#!/bin/sh\n"),
  });
  const manifest = [
    { name: "hook.sh", mode: "copy", source: "/store/hook" },
  ] as const;
  write(workspace, manifest);
  write(workspace, manifest);
  expect(workspace.copied).toEqual(["hook.sh"]);
  workspace.put({ "hook.sh": executable("edited\n") });
  write(workspace, manifest);
  expect(workspace.text("hook.sh")).toBe("#!/bin/sh\n");
  workspace.put({ "hook.sh": file("#!/bin/sh\n") });
  write(workspace, manifest);
  expect(workspace.files.get("hook.sh")?.kind).toBe("executable");
  expect(workspace.copied).toEqual(["hook.sh", "hook.sh", "hook.sh"]);
});

it("makes a copied directory hold exactly its source's files", () => {
  const workspace = new FakeWorkspace().put({
    "/store/rules/first.yaml": file("first\n"),
    "/store/rules/nested/second.yaml": file("second\n"),
    "rules/first.yaml": file("first\n"),
    "rules/nested/second.yaml": file("second\n"),
    "rules/extra.yaml": file("extra\n"),
    "rules.md": file("not under rules\n"),
  });
  write(workspace, [{ name: "rules", mode: "copy", source: "/store/rules" }]);
  expect(
    [...workspace.files.keys()].filter((path) => !path.startsWith("/")),
  ).toEqual(["rules.md", "rules/first.yaml", "rules/nested/second.yaml"]);
});

it.each(["", "/abs", "a/../b", "./a", "a//b", "a/", ".."])(
  "refuses the managed path %j",
  (name) => {
    const workspace = new FakeWorkspace().put({
      "/store/file": file("file\n"),
    });
    expect(() => {
      write(workspace, [{ name, mode: "copy", source: "/store/file" }]);
    }).toThrow(`Invalid managed path: ${name}`);
    expect(workspace.copied).toEqual([]);
  },
);

it("refuses a source that is relative or missing", () => {
  const workspace = new FakeWorkspace().put({ "store/file": file("file\n") });
  expect(() => {
    write(workspace, [{ name: "a.txt", mode: "seed", source: "store/file" }]);
  }).toThrow("Invalid file entry: a.txt");
  expect(() => {
    write(workspace, [{ name: "a.txt", mode: "seed", source: "/store/gone" }]);
  }).toThrow("Missing source for a.txt: /store/gone");
});

it.each(["seed", "copy"] as const)(
  "%s refuses a symlink where the file goes",
  (mode) => {
    const workspace = new FakeWorkspace().put({
      "/store/file": file("file\n"),
      config: symlink("/store/file"),
    });
    expect(() => {
      write(workspace, [{ name: "config", mode, source: "/store/file" }]);
    }).toThrow("Refusing symlink: /workspace/config");
    expect(workspace.files.get("config")).toEqual(symlink("/store/file"));
  },
);

it("refuses to replace a file with a directory or to write under a file", () => {
  const workspace = new FakeWorkspace().put({
    "/store/rules/rule.yaml": file("rule\n"),
    rules: file("a file\n"),
  });
  expect(() => {
    write(workspace, [{ name: "rules", mode: "copy", source: "/store/rules" }]);
  }).toThrow("Refusing to change file type: /workspace/rules");
  for (const mode of ["copy", "seed"] as const)
    expect(() => {
      write(workspace, [
        { name: "rules/rule.yaml", mode, source: "/store/rules/rule.yaml" },
      ]);
    }).toThrow("Refusing non-directory parent: /workspace/rules");
  expect(workspace.text("rules")).toBe("a file\n");
  expect(workspace.copied).toEqual([]);
});
