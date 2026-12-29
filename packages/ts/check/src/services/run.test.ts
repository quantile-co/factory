import { FakeTool } from "@quantile-co/factory-runner/adapters/fakes/fake-tool.ts";
import { CommandFailure } from "@quantile-co/factory-runner/types/command-failure.ts";
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import { expect, it } from "vitest";
import { FakeRepository } from "../adapters/fakes/fake-repository.ts";
import { type RepositoryCheck, run } from "./run.ts";

// A catalog of three checks that each run one tool on their paths.
const catalog: readonly RepositoryCheck[] = [
  {
    name: "first",
    paths: ["*.a"],
    run: ({ tool, paths }) => tool.run("one", paths),
  },
  { name: "second", run: ({ tool }) => tool.run("two", []) },
  {
    name: "third",
    paths: ["*.c"],
    run: ({ tool, paths }) => tool.run("three", paths),
  },
];

function setup(
  listed: readonly string[] | undefined,
  tool = new FakeTool(),
): { tool: FakeTool; deps: Parameters<typeof run>[0] } {
  const repository = new FakeRepository({
    files:
      listed === undefined
        ? {}
        : { "factory.json": JSON.stringify({ check: listed }) },
  });
  return { tool, deps: { catalog, repository, tool, log: () => {} } };
}

const message = (action: () => void): string => {
  try {
    action();
  } catch (error) {
    if (error instanceof AppError) return `${error.kind}: ${error.message}`;
    throw error;
  }
  return "";
};

it("runs the listed checks in the catalog's order, each on its default paths", () => {
  const { tool, deps } = setup(["third", "first"]);
  run(deps);
  expect(tool.calls).toEqual([
    ["one", "*.a"],
    ["three", "*.c"],
  ]);
});

it("stops at the first failure with the tool's exit code", () => {
  const { tool, deps } = setup(
    ["first", "second", "third"],
    new FakeTool({ status: { two: 3 } }),
  );
  expect(() => {
    run(deps);
  }).toThrow(new CommandFailure(3, "two failed"));
  expect(tool.calls.map(([command]) => command)).toEqual(["one", "two"]);
});

it("runs one listed check on paths that replace its defaults", () => {
  const { tool, deps } = setup(["first", "third"]);
  run(deps, { only: "third", paths: ["x.c", ":(exclude)y.c"] });
  expect(tool.calls).toEqual([["three", "x.c", ":(exclude)y.c"]]);
});

it("refuses a check that is unknown or not listed, paths without a check, and paths for a check that takes none", () => {
  const { tool, deps } = setup(["first", "second"]);
  expect(
    message(() => {
      run(deps, { only: "fourth" });
    }),
  ).toBe("invalid: Unknown check fourth; expected one of first, second, third");
  // --only cannot run a check the repository has not chosen.
  expect(
    message(() => {
      run(deps, { only: "third" });
    }),
  ).toBe("invalid: third is not listed in factory.json");
  expect(
    message(() => {
      run(deps, { paths: ["x.a"] });
    }),
  ).toBe("invalid: Paths need one check name");
  expect(
    message(() => {
      run(deps, { only: "second", paths: ["x"] });
    }),
  ).toBe("invalid: second takes no paths");
  expect(tool.calls).toEqual([]);
});

it("needs a factory.json", () => {
  const { tool, deps } = setup(undefined);
  expect(
    message(() => {
      run(deps);
    }),
  ).toContain("factory check needs factory.json");
  expect(tool.calls).toEqual([]);
});

it("names the check to remove when its tool is not installed", () => {
  const { deps } = setup(["second"], new FakeTool({ missing: ["two"] }));
  expect(
    message(() => {
      run(deps);
    }),
  ).toBe(
    "failed: two is not installed; install it or remove second from factory.json",
  );
});

it("gives each check the managed-files and build-config functions", () => {
  const seen: string[] = [];
  const { deps } = setup(["files"]);
  run({
    ...deps,
    catalog: [
      {
        name: "files",
        run: ({ files, buildConfig, repository }) => {
          files?.(repository.root);
          buildConfig?.(repository.root);
        },
      },
    ],
    files: (root) => seen.push(`files ${root}`),
    buildConfig: (root) => seen.push(`build-config ${root}`),
  });
  expect(seen).toEqual(["files /repository", "build-config /repository"]);
});
