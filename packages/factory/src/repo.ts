#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { CommandFailure } from "@quantile-co/factory-github";

/** Which checks or fixes to run, and where. */
export interface RepoOptions {
  /** Run only this task. */
  readonly only?: string;
  /** Pathspecs that replace the task's default selection; needs `only`. */
  readonly paths?: readonly string[];
  /** Tasks to leave out. */
  readonly skip?: readonly string[];
  /** Any directory in the repository; defaults to the working directory. */
  readonly cwd?: string;
}

interface Context {
  readonly root: string;
  readonly paths: readonly string[];
  readonly run: (
    command: string,
    args: readonly string[],
    environment?: NodeJS.ProcessEnv,
  ) => void;
}

interface Task {
  /** The file that turns the task on; a task without one runs when it selects files. */
  readonly config?: string;
  /** Default pathspecs; a task without them takes no paths. */
  readonly paths?: readonly string[];
  readonly run: (context: Context) => void;
}

const nix = ["*.nix"];
const semgrepEnvironment = {
  SEMGREP_SEND_METRICS: "off",
  SEMGREP_ENABLE_VERSION_CHECK: "0",
};

// Git-selected regular files, never symlinks or deleted paths.
function select(
  root: string,
  pathspecs: readonly string[],
  untracked: boolean,
): string[] {
  const listed = execFileSync(
    "git",
    [
      "ls-files",
      "--cached",
      ...(untracked ? ["--others", "--exclude-standard"] : []),
      "-z",
      "--",
      ...pathspecs,
    ],
    { cwd: root, encoding: "utf8" },
  );
  return [...new Set(listed.split("\0"))].filter((file) => {
    if (file === "") return false;
    try {
      return lstatSync(join(root, file)).isFile();
    } catch {
      return false;
    }
  });
}

function head(path: string, length: number): Buffer {
  const buffer = Buffer.alloc(length);
  const descriptor = openSync(path, "r");
  try {
    return buffer.subarray(0, readSync(descriptor, buffer, 0, length, 0));
  } finally {
    closeSync(descriptor);
  }
}

const shebang = /^#!.*[/\s](bash|sh|dash|ksh)(\s|$)/;

// Shell source; direnv's .envrc is not a script ShellCheck can follow.
function shellFiles(
  root: string,
  paths: readonly string[],
  untracked: boolean,
  scripts: boolean,
): string[] {
  return select(root, paths, untracked).filter((file) => {
    if (file === ".envrc") return false;
    if (file.endsWith(".sh")) return true;
    if (!scripts) return false;
    if (file.endsWith(".bash")) return true;
    const line = head(join(root, file), 512).toString("latin1").split("\n")[0];
    return shebang.test(line);
  });
}

// Tracked text files EditorConfig covers, minus the checker config's exclusions.
function editorconfigFiles(root: string, paths: readonly string[]): string[] {
  const checker = join(root, ".editorconfig-checker.json");
  let exclusions: RegExp[] = [];
  if (existsSync(checker)) {
    // The checks below validate the field the type leaves unknown.
    const { Exclude = [] } = JSON.parse(readFileSync(checker, "utf8")) as {
      Exclude?: unknown;
    };
    if (
      !Array.isArray(Exclude) ||
      !Exclude.every((pattern) => typeof pattern === "string")
    )
      throw new Error(".editorconfig-checker.json Exclude must list strings");
    exclusions = Exclude.map((pattern) => new RegExp(pattern));
  }
  for (const path of paths)
    execFileSync(
      "git",
      ["ls-files", "--error-unmatch", "--", `:(literal)${path}`],
      {
        cwd: root,
        stdio: "ignore",
      },
    );
  return select(root, paths.length > 0 ? paths : ["."], false).filter(
    (file) =>
      !head(join(root, file), 8000).includes(0) &&
      !exclusions.some((pattern) => pattern.test(file)),
  );
}

const checks: Record<string, Task> = {
  files: {
    config: "flake.nix",
    run: ({ run }) => run("factory-files", ["check"]),
  },
  flake: {
    config: "flake.nix",
    run: ({ run }) => run("nix", ["flake", "check", "."]),
  },
  "git-hooks": {
    config: ".pre-commit-config.yaml",
    run: ({ run }) =>
      run("prek", [
        "--config",
        ".pre-commit-config.yaml",
        "run",
        "--all-files",
        "--hook-stage",
        "pre-push",
      ]),
  },
  nixfmt: {
    paths: nix,
    run: ({ root, paths, run }) => {
      const files = select(root, paths, true);
      if (files.length > 0) run("nixfmt", ["--check", ...files]);
    },
  },
  deadnix: {
    paths: nix,
    run: ({ root, paths, run }) => {
      const files = select(root, paths, true);
      if (files.length > 0) run("deadnix", ["--fail", ...files]);
    },
  },
  statix: {
    paths: nix,
    run: ({ root, paths, run }) => {
      // Statix checks one path at a time; report every file before failing.
      let failure: unknown;
      for (const file of select(root, paths, true))
        try {
          run("statix", ["check", file]);
        } catch (error) {
          if (!(error instanceof CommandFailure)) throw error;
          failure = error;
        }
      if (failure !== undefined) throw failure;
    },
  },
  editorconfig: {
    config: ".editorconfig",
    paths: [],
    run: ({ root, paths, run }) => {
      const files = editorconfigFiles(root, paths);
      const checker = existsSync(join(root, ".editorconfig-checker.json"))
        ? ["-config", ".editorconfig-checker.json"]
        : [];
      if (files.length > 0)
        run("editorconfig-checker", [...checker, "--", ...files]);
    },
  },
  shellcheck: {
    config: ".shellcheckrc",
    paths: ["."],
    run: ({ root, paths, run }) => {
      const files = shellFiles(root, paths, true, true);
      if (files.length > 0)
        run("shellcheck", ["--rcfile", ".shellcheckrc", "--", ...files]);
    },
  },
  shfmt: {
    // shfmt reads its style from .editorconfig.
    config: ".editorconfig",
    paths: ["."],
    run: ({ root, paths, run }) => {
      const files = shellFiles(root, paths, true, true);
      if (files.length > 0) run("shfmt", ["-d", "--", ...files]);
    },
  },
  markdown: {
    config: ".markdownlint-cli2.jsonc",
    paths: ["*.md"],
    run: ({ root, paths, run }) => {
      const files = select(root, paths, true);
      // markdownlint-cli2 reads arguments as globs; a leading ':' names one file.
      if (files.length > 0)
        run("markdownlint-cli2", [
          "--no-globs",
          "--config",
          ".markdownlint-cli2.jsonc",
          ...files.map((file) => `:${file}`),
        ]);
    },
  },
  actionlint: {
    paths: [".github/workflows/*.yaml", ".github/workflows/*.yml"],
    run: ({ root, paths, run }) => {
      const files = select(root, paths, true);
      if (files.length > 0)
        run("actionlint", ["-pyflakes", "", "--", ...files]);
    },
  },
  "semgrep-tests": {
    config: ".semgrep/tests",
    run: ({ root }) => {
      const result = spawnSync(
        "semgrep",
        [
          "--test",
          ".semgrep/tests",
          "--config",
          ".semgrep",
          "--metrics",
          "off",
          "--json",
        ],
        {
          cwd: root,
          env: { ...process.env, ...semgrepEnvironment },
          encoding: "utf8",
          maxBuffer: 256 * 1024 * 1024,
          stdio: ["ignore", "pipe", "inherit"],
        },
      );
      if (result.error) throw result.error;
      let outcomes: boolean[] = [];
      try {
        // Semgrep's --test --json report; a different shape throws below.
        const { results } = JSON.parse(result.stdout) as {
          results: Record<
            string,
            { checks: Record<string, { passed: boolean }> }
          >;
        };
        outcomes = Object.values(results).flatMap(({ checks }) =>
          Object.values(checks).map(({ passed }) => passed),
        );
      } catch {
        process.stderr.write(result.stdout);
      }
      const status = result.status ?? 1;
      if (status !== 0 || !outcomes.every(Boolean))
        throw new CommandFailure(
          status === 0 ? 1 : status,
          "Semgrep rule tests failed",
        );
      if (outcomes.length === 0)
        throw new CommandFailure(1, "No Semgrep rule tests selected");
      console.log(`Semgrep rule tests passed (${outcomes.length}).`);
    },
  },
  semgrep: {
    config: ".semgrep",
    paths: ["."],
    run: ({ paths, run }) =>
      run(
        "semgrep",
        [
          "scan",
          "--config",
          ".semgrep",
          "--metrics",
          "off",
          "--no-rewrite-rule-ids",
          "--jobs",
          "1",
          "--error",
          "--strict",
          "--scan-unknown-extensions",
          "--quiet",
          "--",
          ...paths,
        ],
        semgrepEnvironment,
      ),
  },
  trivy: {
    config: "trivy.yaml",
    paths: ["."],
    run: ({ root, paths, run }) => {
      for (const directory of paths) {
        if (!existsSync(join(root, directory)))
          throw new Error(`Missing Trivy scan directory: ${directory}`);
        run("trivy", [
          "repo",
          "--config",
          resolve(root, "trivy.yaml"),
          "--",
          directory,
        ]);
      }
    },
  },
  typos: {
    config: "typos.toml",
    paths: ["."],
    run: ({ root, paths, run }) => {
      const files = select(root, paths, true);
      if (files.length > 0)
        run("typos", [
          "--config",
          resolve(root, "typos.toml"),
          "--force-exclude",
          "--",
          ...files,
        ]);
    },
  },
  vale: {
    config: ".vale.ini",
    // Agent guidance, test fixtures and legal notices keep their wording.
    paths: [
      "*.md",
      ":(exclude,glob)**/AGENTS.md",
      ":(exclude,glob)nix/**/fixtures/**",
      ":(exclude,glob)etc/license/**",
      ":(exclude)NOTICE.md",
    ],
    run: ({ root, paths, run }) => {
      const files = select(root, paths, true);
      if (files.length > 0)
        run("vale", ["--no-global", "--config", ".vale.ini", "--", ...files]);
    },
  },
  yamllint: {
    config: ".yamllint.yaml",
    paths: ["*.yaml", "*.yml"],
    run: ({ root, paths, run }) => {
      const files = select(root, paths, true);
      if (files.length > 0)
        run("yamllint", ["--config-file", ".yamllint.yaml", "--", ...files]);
    },
  },
  taplo: {
    config: "taplo.toml",
    paths: ["*.toml"],
    run: ({ root, paths, run }) => {
      const files = select(root, paths, false);
      if (files.length > 0)
        run("taplo", [
          "check",
          "--config",
          resolve(root, "taplo.toml"),
          ...files,
        ]);
    },
  },
  "taplo-format": {
    config: "taplo.toml",
    paths: ["*.toml"],
    run: ({ root, paths, run }) => {
      const files = select(root, paths, false);
      if (files.length > 0)
        run("taplo", [
          "format",
          "--check",
          "--diff",
          "--config",
          resolve(root, "taplo.toml"),
          ...files,
        ]);
    },
  },
  typescript: {
    config: "tsconfig.json",
    run: ({ run }) => run("pnpm", ["exec", "tsc", "--noEmit"]),
  },
  oxlint: {
    config: ".oxlintrc.json",
    paths: ["."],
    run: ({ paths, run }) => run("pnpm", ["exec", "oxlint", ...paths]),
  },
  oxfmt: {
    config: ".oxfmtrc.json",
    paths: ["."],
    run: ({ paths, run }) =>
      run("pnpm", ["exec", "oxfmt", "--check", ...paths]),
  },
  knip: {
    config: "knip.json",
    run: ({ run }) => run("pnpm", ["exec", "knip"]),
  },
};

// Fixes rewrite tracked files only.
const fixes: Record<string, Task> = {
  files: {
    config: "flake.nix",
    run: ({ run }) => run("factory-files", ["write"]),
  },
  nixfmt: {
    paths: nix,
    run: ({ root, paths, run }) => {
      const files = select(root, paths, false);
      if (files.length > 0) run("nixfmt", files);
    },
  },
  shfmt: {
    config: ".editorconfig",
    paths: ["*.sh"],
    run: ({ root, paths, run }) => {
      const files = shellFiles(root, paths, false, false);
      if (files.length > 0) run("shfmt", ["-w", "--", ...files]);
    },
  },
  taplo: {
    config: "taplo.toml",
    paths: ["*.toml"],
    run: ({ root, paths, run }) => {
      const files = select(root, paths, false);
      if (files.length > 0)
        run("taplo", [
          "format",
          "--config",
          resolve(root, "taplo.toml"),
          ...files,
        ]);
    },
  },
  editorconfig: {
    config: ".editorconfig",
    paths: [],
    run: ({ root, paths }) => {
      // Each non-empty file ends in exactly one line ending.
      for (const file of editorconfigFiles(root, paths)) {
        const path = join(root, file);
        const text = readFileSync(path, "latin1");
        const ending = /(\r?\n)+$/.exec(text);
        const body = ending ? text.slice(0, ending.index) : text;
        const fixed = body === "" ? "" : body + (ending?.[1] ?? "\n");
        if (fixed !== text) {
          writeFileSync(path, fixed, "latin1");
          console.log(`Fixed the end of ${file}`);
        }
      }
    },
  },
  oxlint: {
    config: ".oxlintrc.json",
    paths: ["."],
    run: ({ paths, run }) => run("pnpm", ["exec", "oxlint", "--fix", ...paths]),
  },
  oxfmt: {
    config: ".oxfmtrc.json",
    paths: ["."],
    run: ({ paths, run }) =>
      run("pnpm", ["exec", "oxfmt", "--write", ...paths]),
  },
};

/** The checks `check` runs, in order; each runs only when its config file exists. */
export const checkNames: readonly string[] = Object.keys(checks);
/** The fixes `fix` runs, in order. */
export const fixNames: readonly string[] = Object.keys(fixes);

function runTasks(
  tasks: Readonly<Record<string, Task>>,
  options: RepoOptions,
): void {
  const { only, paths = [], skip = [] } = options;
  for (const name of [...skip, ...(only === undefined ? [] : [only])])
    if (!(name in tasks))
      throw new Error(
        `Unknown task ${name}; expected one of ${Object.keys(tasks).join(", ")}`,
      );
  if (
    paths.length > 0 &&
    (only === undefined || tasks[only].paths === undefined)
  )
    throw new Error(
      only === undefined
        ? "Paths need one task name"
        : `${only} takes no paths`,
    );
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
    cwd: options.cwd,
    encoding: "utf8",
  }).trim();
  let current = "";
  const run: Context["run"] = (command, args, environment = {}) => {
    const result = spawnSync(command, args, {
      cwd: root,
      env: { ...process.env, ...environment },
      stdio: "inherit",
    });
    if (
      result.error !== undefined &&
      "code" in result.error &&
      result.error.code === "ENOENT"
    )
      throw new Error(
        `${command} is not installed; install it or pass --skip ${current}`,
      );
    if (result.error) throw result.error;
    if (result.signal) {
      process.kill(process.pid, result.signal);
      throw new CommandFailure(130, `${command} was interrupted`);
    }
    if (result.status !== 0)
      throw new CommandFailure(result.status ?? 1, `${command} failed`);
  };
  for (const [name, task] of Object.entries(tasks)) {
    if (only !== undefined ? name !== only : skip.includes(name)) continue;
    if (task.config !== undefined && !existsSync(join(root, task.config)))
      continue;
    current = name;
    task.run({
      root,
      paths: paths.length > 0 ? paths : (task.paths ?? []),
      run,
    });
  }
}

/** Run the repository checks whose config files exist; stop at the first failure. */
export function check(options: RepoOptions = {}): void {
  runTasks(checks, options);
}

/** Rewrite tracked files with the fixes whose config files exist. */
export function fix(options: RepoOptions = {}): void {
  runTasks(fixes, options);
}

const usage = `Usage: factory-repo check|fix [--only <task> [paths...]] [--skip <task>...]

Repository checks and fixes; each runs only when its config file exists.

  check   ${checkNames.join(", ")}
  fix     ${fixNames.join(", ")}`;

/** The factory-repo command: `check` and `fix`. */
function main(args: readonly string[]): void {
  const { positionals, values } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      only: { type: "string" },
      skip: { type: "string", multiple: true, default: [] },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help === true) {
    console.log(usage);
    return;
  }
  const [command, ...paths] = positionals;
  const options = { only: values.only, skip: values.skip, paths };
  if (command === "check") check(options);
  else if (command === "fix") fix(options);
  else throw new Error(usage);
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = error instanceof CommandFailure ? error.exitCode : 1;
  }
}
