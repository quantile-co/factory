import { expect, it } from "vitest";
import {
  executable,
  FakeWorkspace,
  file,
  symlink,
} from "../adapters/fakes/fake-workspace.ts";
import { check } from "./check.ts";

const copy = { name: "copy.txt", mode: "copy", source: "/store/copy" } as const;
const seed = { name: "seed.txt", mode: "seed", source: "/store/seed" } as const;

function workspace(): FakeWorkspace {
  return new FakeWorkspace().put({
    "/store/copy": file("copy\n"),
    "/store/seed": file("seed\n"),
    "copy.txt": file("copy\n"),
    "seed.txt": file("seed\n"),
  });
}

it("passes when every entry is checked in and every copy is fresh", () => {
  const files = workspace().add("copy.txt").add("seed.txt");
  expect(() => {
    check(files, [copy, seed]);
  }).not.toThrow();
});

it("needs a Git work tree", () => {
  const outside = workspace();
  outside.repository = false;
  expect(() => {
    check(outside, [copy]);
  }).toThrow("/workspace is not in a Git work tree");
});

it("reports the entries that are not checked in before any drift", () => {
  const files = workspace().put({ "copy.txt": file("edited\n") });
  expect(() => {
    check(files, [copy, seed]);
  }).toThrow("Managed files are not checked in: copy.txt, seed.txt");
  expect(() => {
    check(files.add("copy.txt").add("seed.txt"), [copy, seed]);
  }).toThrow("Copied files differ from fresh copies: copy.txt");
});

it("lets a seed's checked-in edits differ from its source", () => {
  const files = workspace().put({ "seed.txt": file("user edit\n") });
  files.add("copy.txt").add("seed.txt");
  expect(() => {
    check(files, [copy, seed]);
  }).not.toThrow();
});

it("catches a copy the index holds stale, though the working tree is fresh", () => {
  const files = workspace()
    .put({ "copy.txt": file("committed drift\n") })
    .add("copy.txt")
    .put({ "copy.txt": file("copy\n") });
  expect(() => {
    check(files, [copy]);
  }).toThrow("Copied files differ from fresh copies: copy.txt");
});

it("catches an executable bit lost in the working tree or the index", () => {
  const hook = {
    name: "hook.sh",
    mode: "copy",
    source: "/store/hook",
  } as const;
  const files = new FakeWorkspace().put({
    "/store/hook": executable("#!/bin/sh\n"),
    "hook.sh": executable("#!/bin/sh\n"),
  });
  check(files.add("hook.sh"), [hook]);
  files.put({ "hook.sh": file("#!/bin/sh\n") });
  expect(() => {
    check(files, [hook]);
  }).toThrow("differ from fresh copies: hook.sh");
  // As `git update-index --chmod=-x` with the working tree restored.
  files.add("hook.sh").put({ "hook.sh": executable("#!/bin/sh\n") });
  expect(() => {
    check(files, [hook]);
  }).toThrow("differ from fresh copies: hook.sh");
});

it("needs every member of a copied directory in the index, and no other", () => {
  const rules = {
    name: "rules",
    mode: "copy",
    source: "/store/rules",
  } as const;
  const files = new FakeWorkspace().put({
    "/store/rules/first.yaml": file("first\n"),
    "/store/rules/second.yaml": file("second\n"),
    "rules/first.yaml": file("first\n"),
    "rules/second.yaml": file("second\n"),
  });
  expect(() => {
    check(files.add("rules/first.yaml"), [rules]);
  }).toThrow("differ from fresh copies: rules");
  check(files.add("rules/second.yaml"), [rules]);
  // A file the index still holds after the working tree dropped it.
  files.index = [
    ...files.index,
    { path: "rules/third.yaml", mode: "100644", object: "object of third\n" },
  ];
  expect(() => {
    check(files, [rules]);
  }).toThrow("differ from fresh copies: rules");
  // The same count of entries, with another path in place of a member.
  files.index = files.index.filter(({ path }) => path !== "rules/second.yaml");
  expect(() => {
    check(files, [rules]);
  }).toThrow("differ from fresh copies: rules");
});

it("reports a copy that is missing from the working tree", () => {
  const files = workspace().add("copy.txt");
  files.files.delete("copy.txt");
  expect(() => {
    check(files, [copy]);
  }).toThrow("differ from fresh copies: copy.txt");
});

it("refuses a symlink where a managed file goes, and an invalid path", () => {
  const files = workspace().put({ "copy.txt": symlink("/store/copy") });
  expect(() => {
    check(files.add("copy.txt"), [copy]);
  }).toThrow("Refusing symlink: /workspace/copy.txt");
  expect(() => {
    check(workspace(), [{ ...copy, name: "../copy.txt" }]);
  }).toThrow("Invalid managed path: ../copy.txt");
});
