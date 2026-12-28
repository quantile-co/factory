import { expect, it } from "vitest";
import {
  FakeCommitReader,
  type FakeCommitReaderOptions,
  head,
  jobTokenCommit,
  person,
} from "../adapters/fakes/fake-commit-reader.ts";
import { FakeReporter } from "../adapters/fakes/fake-reporter.ts";
import { checkName, renovateMark } from "../types/mark.ts";
import { mark } from "./mark.ts";

function setup(options: FakeCommitReaderOptions = {}): {
  reader: FakeCommitReader;
  reporter: FakeReporter;
} {
  return {
    reader: new FakeCommitReader({
      files: ["pnpm-lock.yaml"],
      commits: [jobTokenCommit],
      ...options,
    }),
    reporter: new FakeReporter(),
  };
}

it("marks Renovate's job-token commits and evaluates Check squared on each", async () => {
  const deps = setup();
  expect(await mark(deps, [head, head])).toEqual({
    marked: [head],
    rejected: [],
  });
  expect(deps.reporter.posted).toMatchObject([
    { sha: head, name: renovateMark, conclusion: "success" },
    { sha: head, name: checkName },
    { sha: head, name: "All" },
  ]);
});

it("rejects a commit that is not a verified job-token commit or is not in the repository, and still marks the rest", async () => {
  const other = "b".repeat(40);
  const missing = "d".repeat(40);
  const deps = setup({ commits: [jobTokenCommit, { ...person, sha: other }] });
  expect(await mark(deps, [head, other, missing])).toEqual({
    marked: [head],
    rejected: [other, missing],
  });
  expect(
    deps.reporter.posted.filter(({ name }) => name === renovateMark),
  ).toMatchObject([{ sha: head }]);
});

it("marks only commits that change nothing but dependency files", async () => {
  for (const [files, marked] of [
    [["package.json", "apps/ts/web/package.json", "pnpm-lock.yaml"], true],
    [["pnpm-workspace.yaml", "flake.lock"], true],
    [["pnpm-lock.yaml", "packages/ts/caches/src/services/sign.ts"], false],
    [["nix/github/workflows/default.nix"], false],
    [["package.json.bak"], false],
    // A rename into a dependency file lists the path it came from too.
    [["package.json", "build.sh"], false],
    [[], false],
  ] as const) {
    const deps = setup({ files });
    const result = await mark(deps, [head]);
    expect(result.marked.length === 1, files.join(",")).toBe(marked);
    expect(deps.reporter.posted.length > 0, files.join(",")).toBe(marked);
  }
});

it("rejects a commit whose file list GitHub cut short", async () => {
  const deps = setup({ partialFiles: true });
  expect(await mark(deps, [head])).toEqual({ marked: [], rejected: [head] });
});

it("marks nothing for an empty list", async () => {
  const deps = setup();
  expect(await mark(deps, [])).toEqual({ marked: [], rejected: [] });
  expect(deps.reader.calls).toEqual([]);
});
