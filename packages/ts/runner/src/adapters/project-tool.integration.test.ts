import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { Captured, Tool } from "../services/tool.ts";
import { CommandFailure } from "../types/command-failure.ts";
import { ToolNotInstalled } from "../types/tool-not-installed.ts";
import { FakeTool } from "./fakes/fake-tool.ts";
import {
  nodeTool,
  type Project,
  pythonModule,
  pythonTool,
  readNodeTool,
  readPythonModule,
} from "./project-tool.ts";

function python3(): string | undefined {
  try {
    return execFileSync("sh", ["-c", "command -v python3"], {
      encoding: "utf8",
    }).trim();
  } catch {
    return undefined;
  }
}

const python = python3();
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "factory-project-tool-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const project = (tool: Tool, ...installed: readonly string[]): Project => ({
  repository: { exists: (path) => installed.includes(path) },
  tool,
});

/** What `work` throws. */
function thrown(work: () => unknown): unknown {
  try {
    work();
  } catch (error) {
    return error;
  }
  return undefined;
}

/**
 * A uv that has one environment: a folder with a `python` that links to the
 * real one, as a virtual environment has. It runs what `uv run` was given.
 */
class OneEnvironment implements Tool {
  readonly #bin: string;

  constructor(bin: string) {
    this.#bin = bin;
  }

  capture(command: string, args: readonly string[]): Captured {
    const given = [command, ...args.slice(0, 3)].join(" ");
    if (given !== "uv run --all-packages python")
      throw new Error(`Expected uv run, got ${given}`);
    const result = spawnSync(join(this.#bin, "python"), args.slice(3), {
      cwd: root,
      encoding: "utf8",
      env: { PATH: `${root}/elsewhere`, PYTHONPATH: join(root, "site") },
    });
    return { status: result.status ?? 1, stdout: result.stdout };
  }

  read(command: string, args: readonly string[]): string {
    return this.capture(command, args).stdout;
  }

  run(command: string, args: readonly string[]): void {
    const { status } = this.capture(command, args);
    if (status !== 0) throw new CommandFailure(status, `${command} failed`);
  }
}

/** A program that exits with `status`, in the folder `where` of the root. */
function program(where: string, name: string, status: number): void {
  mkdirSync(join(root, where), { recursive: true });
  writeFileSync(join(root, where, name), `#!/bin/sh\nexit ${status}\n`);
  chmodSync(join(root, where, name), 0o755);
}

/** The environment's folder of programs, with its own python in it. */
function environment(): OneEnvironment {
  const bin = join(root, "venv/bin");
  mkdirSync(bin, { recursive: true });
  symlinkSync(python ?? "", join(bin, "python"));
  return new OneEnvironment(bin);
}

it("runs a dev dependency through pnpm, and only one the repository installed", () => {
  const tool = new FakeTool({ stdout: { pnpm: "printed" } });
  const installed = project(tool, "node_modules/.bin/knip");
  nodeTool(installed, "knip", ["--strict"]);
  expect(readNodeTool(installed, "knip", ["--json"])).toBe("printed");
  expect(tool.calls).toEqual([
    ["pnpm", "exec", "knip", "--strict"],
    ["pnpm", "exec", "knip", "--json"],
  ]);
  expect(thrown(() => readNodeTool(installed, "oxlint", []))).toEqual(
    new ToolNotInstalled("oxlint"),
  );
  expect(
    thrown(() => {
      nodeTool(installed, "oxlint", []);
    }),
  ).toEqual(new ToolNotInstalled("oxlint"));
  expect(tool.calls).toHaveLength(2);
});

it("names the dev dependency that failed, with its exit status, and not pnpm", () => {
  const installed = project(
    new FakeTool({ status: { pnpm: 3 } }),
    "node_modules/.bin/knip",
  );
  const failure = new CommandFailure(3, "knip failed");
  expect(
    thrown(() => {
      nodeTool(installed, "knip", []);
    }),
  ).toEqual(failure);
  expect(thrown(() => readNodeTool(installed, "knip", []))).toEqual(failure);
});

it.skipIf(python === undefined)(
  "runs a Python tool from the environment's own programs, never from PATH",
  () => {
    const uv = environment();
    program("venv/bin", "passes", 0);
    program("venv/bin", "fails", 4);
    program("elsewhere", "outside", 0);
    pythonTool(project(uv), "passes", []);
    expect(
      thrown(() => {
        pythonTool(project(uv), "fails", []);
      }),
    ).toEqual(new CommandFailure(4, "fails failed"));
    expect(
      thrown(() => {
        pythonTool(project(uv), "outside", []);
      }),
    ).toEqual(new ToolNotInstalled("outside"));
  },
);

it.skipIf(python === undefined)(
  "runs a module of a Python dev dependency and returns what it printed",
  () => {
    const uv = environment();
    mkdirSync(join(root, "site/factory_build/cli"), { recursive: true });
    writeFileSync(join(root, "site/factory_build/__init__.py"), "");
    writeFileSync(join(root, "site/factory_build/cli/__init__.py"), "");
    writeFileSync(
      join(root, "site/factory_build/cli/rows.py"),
      'import sys\nif __name__ == "__main__":\n    print(sys.argv[1:])\n    sys.exit(len(sys.argv) - 2)\n',
    );
    expect(
      readPythonModule(project(uv), "factory_build.cli.rows", ["--check"]),
    ).toBe("['--check']\n");
    // The module's own failure, under its package's name.
    expect(
      thrown(() =>
        readPythonModule(project(uv), "factory_build.cli.rows", ["a", "b"]),
      ),
    ).toEqual(new CommandFailure(1, "factory_build failed"));
    expect(
      thrown(() => readPythonModule(project(uv), "factory_check.cli.rows", [])),
    ).toEqual(new ToolNotInstalled("factory_check"));
    // Shown instead of returned: the same module, failure and absence.
    pythonModule(project(uv), "factory_build.cli.rows", ["--check"]);
    expect(
      thrown(() => {
        pythonModule(project(uv), "factory_build.cli.rows", ["a", "b"]);
      }),
    ).toEqual(new CommandFailure(1, "factory_build failed"));
    expect(
      thrown(() => {
        pythonModule(project(uv), "factory_check.cli.rows", []);
      }),
    ).toEqual(new ToolNotInstalled("factory_check"));
  },
);
