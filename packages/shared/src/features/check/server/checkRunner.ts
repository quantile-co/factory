// Repository checks: each runs only when the repository's factory.json lists
// it, in the repository's root, and the first failure stops the run. A tool's
// own config file only configures it; without one the tool runs on its defaults.
import { execFileSync, spawnSync } from "node:child_process";
import {
  closeSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { factoryConfigFile, factoryConfigKeys } from "../squared.ts";

/** A failed tool, with the exit code the factory command exits with. */
export class CommandFailure extends Error {
  readonly exitCode: number;

  constructor(exitCode: number, message: string) {
    super(message);
    this.exitCode = exitCode;
  }
}

/** Which listed checks to run, and where. */
export interface RepoOptions {
  /** Run only this listed check. */
  readonly only?: string;
  /** Pathspecs that replace the check's default selection; needs `only`. */
  readonly paths?: readonly string[];
  /** Any directory in the repository; defaults to the working directory. */
  readonly cwd?: string;
  /**
   * How the files check verifies the repository's managed files; the factory
   * command passes Shared's files feature with the manifest Nix wrote.
   */
  readonly files?: (root: string) => void;
}

interface RunOptions {
  /** Variables to add; an undefined value removes the variable. */
  readonly env?: NodeJS.ProcessEnv;
  /** Directory to run in; defaults to the repository root. */
  readonly cwd?: string;
}

interface Context {
  readonly root: string;
  readonly files?: (root: string) => void;
  readonly paths: readonly string[];
  readonly run: (
    command: string,
    args: readonly string[],
    options?: RunOptions,
  ) => void;
  /** Like run, but also returns what the tool wrote to stdout. */
  readonly read: (
    command: string,
    args: readonly string[],
    options?: RunOptions,
  ) => string;
}

interface Task {
  /** Default pathspecs; a check without them takes no paths. */
  readonly paths?: readonly string[];
  readonly run: (context: Context) => void;
}

const nix = ["*.nix"];
const generated = [
  ":(exclude,glob)**/build/**",
  ":(exclude,glob)**/vendor/**",
  ":(exclude,glob)**/third_party/**",
];
const go = [
  "*.go",
  ":(exclude)*.pb.go",
  ":(exclude)*.gen.go",
  ":(exclude)*_templ.go",
  ":(exclude,glob)**/vendor/**",
];
const python = ["*.py", "*.pyi"];
// Split, so keep-sorted never reads this file's own source as a block.
const sortedBlock = ["keep-sorted", "start"].join(" ");
// Go tools must use the pinned toolchain and never touch go.mod or go.sum.
const goEnvironment = {
  GOROOT: undefined,
  GOBIN: undefined,
  GOTOOLCHAIN: "local",
  GOFLAGS: "-mod=readonly -buildvcs=false",
};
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

/**
 * A tool's config flag and file, or nothing when the repository has none, so
 * the tool runs on its own defaults. Absolute for tools that run elsewhere.
 */
function configFile(
  root: string,
  flag: string,
  file: string,
  absolute = false,
): string[] {
  if (!existsSync(join(root, file))) return [];
  return [flag, absolute ? resolve(root, file) : file];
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

function text(root: string, file: string): boolean {
  return !head(join(root, file), 8000).includes(0);
}

// Run a tool once per file, reporting every file before failing.
function each(files: readonly string[], check: (file: string) => void): void {
  let failure: unknown;
  for (const file of files)
    try {
      check(file);
    } catch (error) {
      if (!(error instanceof CommandFailure)) throw error;
      failure = error;
    }
  if (failure !== undefined) throw failure;
}

// GitHub links must pin a full commit, since a branch or tag moves.
const githubLink =
  /github\.com\/[^/\s<>"'`]+\/[^/\s<>"'`]+\/(?:blob|tree)\/([^/\s?#<>"'`()]+)/g;

function unpinnedLinks(source: string): string[] {
  return [...source.matchAll(githubLink)]
    .filter(([, ref]) => !/^[0-9a-f]{40}$/.test(ref))
    .map(([link]) => link);
}

/** Commits on HEAD that no remote has yet: what the next push sends. */
function unpushedCommits(root: string): string[] {
  const born = spawnSync("git", ["rev-parse", "--verify", "--quiet", "HEAD"], {
    cwd: root,
    stdio: "ignore",
  });
  if (born.status !== 0) return [];
  return execFileSync("git", ["rev-list", "HEAD", "--not", "--remotes"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\n")
    .filter((commit) => commit !== "");
}

/** Every tracked path, including symlinks, that the working tree still has. */
function tracked(root: string): string[] {
  return execFileSync("git", ["ls-files", "--cached", "-z"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  })
    .split("\0")
    .filter((file) => file !== "");
}

// Fail with every problem listed, or pass when there are none.
function report(title: string, problems: readonly string[]): void {
  if (problems.length > 0)
    throw new CommandFailure(1, `${title}:\n${problems.join("\n")}`);
}

const largeFileKb = 1200;
// Every conflict Git writes opens and closes with a labeled marker; the
// "=======" between them is also a Markdown heading underline, so it is not one.
const conflictMarker = /^(<{7}|>{7}) /;

/**
 * Why a JSON document is invalid: a parse error, or each object key that
 * repeats, which JSON.parse accepts by keeping the last value.
 */
function jsonProblems(source: string): string[] {
  try {
    JSON.parse(source);
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
  // The document is valid, so its strings and brackets are enough to track
  // which strings are keys; numbers and literals never hold either.
  const problems: string[] = [];
  const objects: ({ keys: Set<string>; key: boolean } | undefined)[] = [];
  for (const [token] of source.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\]:,]/g)) {
    const current = objects.at(-1);
    if (token === "{") objects.push({ keys: new Set(), key: true });
    else if (token === "[") objects.push(undefined);
    else if (token === "}" || token === "]") objects.pop();
    else if (current !== undefined && token === ":") current.key = false;
    else if (current !== undefined && token === ",") current.key = true;
    else if (current?.key === true) {
      // A JSON string token decodes to its string.
      const key = JSON.parse(token) as string;
      if (current.keys.has(key)) problems.push(`duplicate key ${token}`);
      current.keys.add(key);
    }
  }
  return problems;
}

// Files a compilation database compiles, by absolute path.
function compiledFiles(root: string): Set<string> {
  const database = join(root, "compile_commands.json");
  if (!existsSync(database))
    throw new CommandFailure(
      1,
      "clang-tidy needs compile_commands.json in the repository root",
    );
  // JSON.parse returns any; the checks below validate each entry's fields.
  const entries = JSON.parse(readFileSync(database, "utf8")) as unknown;
  const files = Array.isArray(entries)
    ? entries.flatMap((entry: Readonly<Record<string, unknown>>) =>
        typeof entry.directory === "string" && typeof entry.file === "string"
          ? [resolve(entry.directory, entry.file)]
          : [],
      )
    : [];
  if (!Array.isArray(entries) || files.length !== entries.length)
    throw new CommandFailure(1, "compile_commands.json has no valid entries");
  return new Set(files);
}

const checks: Record<string, Task> = {
  gitleaks: {
    run: ({ root, run }) => {
      const shallow = execFileSync(
        "git",
        ["rev-parse", "--is-shallow-repository"],
        { cwd: root, encoding: "utf8" },
      ).trim();
      if (shallow !== "false")
        throw new CommandFailure(
          1,
          "Gitleaks scans full history and needs an unshallow checkout",
        );
      const config = configFile(root, "--config", ".gitleaks.toml", true);
      run("gitleaks", ["git", "--no-banner", "--redact", ...config, "."]);
      // Scan the working tree's own files too, including untracked ones, but
      // not ignored dependencies, local credentials or symlink targets.
      const snapshot = mkdtempSync(join(tmpdir(), "factory-gitleaks-"));
      try {
        for (const file of select(root, ["."], true))
          cpSync(join(root, file), join(snapshot, file));
        run("gitleaks", [
          "dir",
          "--no-banner",
          "--redact",
          ...config,
          snapshot,
        ]);
      } finally {
        rmSync(snapshot, { recursive: true, force: true });
      }
    },
  },
  permalinks: {
    // Copied Semgrep packs keep upstream documentation links.
    paths: [".", ":(exclude,glob).semgrep/packs/**"],
    run: ({ root, paths }) => {
      const found = select(root, paths, false)
        .filter((file) => text(root, file))
        .flatMap((file) =>
          unpinnedLinks(readFileSync(join(root, file), "utf8")).map(
            (link) => `${file}: ${link}`,
          ),
        );
      if (found.length > 0)
        throw new CommandFailure(
          1,
          `GitHub links must name a full commit SHA:\n${found.join("\n")}`,
        );
    },
  },
  json: {
    // tsconfig files allow comments, so they are not strict JSON.
    paths: ["*.json", ":(exclude,glob)**/*tsconfig.json"],
    run: ({ root, paths }) =>
      report(
        "Invalid JSON",
        select(root, paths, true).flatMap((file) =>
          jsonProblems(readFileSync(join(root, file), "utf8")).map(
            (problem) => `${file}: ${problem}`,
          ),
        ),
      ),
  },
  "large-files": {
    paths: ["."],
    run: ({ root, paths }) => {
      const files = select(root, paths, false);
      // Git LFS stores these outside the repository, so their size is fine.
      const lfs = new Set(
        files.length === 0
          ? []
          : execFileSync(
              "git",
              ["check-attr", "-z", "filter", "--", ...files],
              {
                cwd: root,
                encoding: "utf8",
                maxBuffer: 256 * 1024 * 1024,
              },
            )
              .split("\0")
              .flatMap((field, index, fields) =>
                index % 3 === 2 && field === "lfs" ? [fields[index - 2]] : [],
              ),
      );
      report(
        `Files over ${largeFileKb} KB; store them with Git LFS or leave them out`,
        files.filter(
          (file) =>
            !lfs.has(file) &&
            lstatSync(join(root, file)).size > largeFileKb * 1024,
        ),
      );
    },
  },
  "merge-conflicts": {
    paths: ["."],
    run: ({ root, paths }) =>
      report(
        "Merge conflict markers",
        select(root, paths, false)
          .filter((file) => text(root, file))
          .flatMap((file) =>
            readFileSync(join(root, file), "utf8")
              .split("\n")
              .flatMap((line, index) =>
                conflictMarker.test(line) ? [`${file}:${index + 1}`] : [],
              ),
          ),
      ),
  },
  "case-conflicts": {
    run: ({ root }) => {
      // Paths and their directories that differ only in case, which a
      // case-insensitive file system such as macOS's cannot check out.
      const byCase = new Map<string, Set<string>>();
      for (const file of tracked(root)) {
        const parts = file.split("/");
        for (let length = 1; length <= parts.length; length++) {
          const path = parts.slice(0, length).join("/");
          const key = path.toLowerCase();
          byCase.set(key, (byCase.get(key) ?? new Set()).add(path));
        }
      }
      report(
        "Paths that differ only in case",
        [...byCase.values()]
          .filter((paths) => paths.size > 1)
          .map((paths) => [...paths].sort().join(", ")),
      );
    },
  },
  symlinks: {
    run: ({ root }) =>
      report(
        "Broken symlinks",
        tracked(root).filter((file) => {
          try {
            return (
              lstatSync(join(root, file)).isSymbolicLink() &&
              !existsSync(join(root, file))
            );
          } catch {
            return false;
          }
        }),
      ),
  },
  shebangs: {
    run: ({ root }) =>
      report(
        "Executable files without a shebang",
        execFileSync("git", ["ls-files", "--stage", "-z"], {
          cwd: root,
          encoding: "utf8",
          maxBuffer: 256 * 1024 * 1024,
        })
          .split("\0")
          .flatMap((entry) => {
            const [mode, file] = [entry.slice(0, 6), entry.split("\t")[1]];
            if (mode !== "100755" || !existsSync(join(root, file))) return [];
            const start = head(join(root, file), 8000);
            return start.includes(0) ||
              start.toString("latin1").startsWith("#!")
              ? []
              : [file];
          }),
      ),
  },
  commitizen: {
    run: ({ root, run }) => {
      for (const commit of unpushedCommits(root)) {
        const message = execFileSync(
          "git",
          ["log", "-1", "--format=%B", commit],
          { cwd: root, encoding: "utf8" },
        );
        run("cz", [
          ...configFile(root, "--config", ".cz.toml"),
          "check",
          "--message",
          message,
        ]);
      }
    },
  },
  files: {
    run: ({ root, files }) => {
      if (files === undefined)
        throw new Error("The files check needs a managed-file manifest");
      files(root);
    },
  },
  flake: {
    run: ({ run }) => run("nix", ["flake", "check", "."]),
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
    paths: ["."],
    run: ({ root, paths, run }) => {
      const files = shellFiles(root, paths, true, true);
      if (files.length > 0)
        run("shellcheck", [
          ...configFile(root, "--rcfile", ".shellcheckrc"),
          "--",
          ...files,
        ]);
    },
  },
  shfmt: {
    // shfmt reads its style from .editorconfig.
    paths: ["."],
    run: ({ root, paths, run }) => {
      const files = shellFiles(root, paths, true, true);
      if (files.length > 0) run("shfmt", ["-d", "--", ...files]);
    },
  },
  markdown: {
    paths: ["*.md"],
    run: ({ root, paths, run }) => {
      const files = select(root, paths, true);
      // markdownlint-cli2 reads arguments as globs; a leading ':' names one file.
      if (files.length > 0)
        run("markdownlint-cli2", [
          "--no-globs",
          ...configFile(root, "--config", ".markdownlint-cli2.jsonc"),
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
        { env: semgrepEnvironment },
      ),
  },
  trivy: {
    paths: ["."],
    run: ({ root, paths, run }) => {
      for (const directory of paths) {
        if (!existsSync(join(root, directory)))
          throw new Error(`Missing Trivy scan directory: ${directory}`);
        run("trivy", [
          "repo",
          ...configFile(root, "--config", "trivy.yaml", true),
          "--",
          directory,
        ]);
      }
    },
  },
  typos: {
    paths: ["."],
    run: ({ root, paths, run }) => {
      const files = select(root, paths, true);
      if (files.length > 0)
        run("typos", [
          ...configFile(root, "--config", "typos.toml", true),
          "--force-exclude",
          "--",
          ...files,
        ]);
    },
  },
  vale: {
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
        run("vale", [
          "--no-global",
          ...configFile(root, "--config", ".vale.ini"),
          "--",
          ...files,
        ]);
    },
  },
  yamllint: {
    paths: ["*.yaml", "*.yml"],
    run: ({ root, paths, run }) => {
      const files = select(root, paths, true);
      if (files.length > 0)
        run("yamllint", [
          ...configFile(root, "--config-file", ".yamllint.yaml"),
          "--",
          ...files,
        ]);
    },
  },
  taplo: {
    paths: ["*.toml"],
    run: ({ root, paths, run }) => {
      const files = select(root, paths, false);
      if (files.length > 0)
        run("taplo", [
          "check",
          ...configFile(root, "--config", "taplo.toml", true),
          ...files,
        ]);
    },
  },
  "taplo-format": {
    paths: ["*.toml"],
    run: ({ root, paths, run }) => {
      const files = select(root, paths, false);
      if (files.length > 0)
        run("taplo", [
          "format",
          "--check",
          "--diff",
          ...configFile(root, "--config", "taplo.toml", true),
          ...files,
        ]);
    },
  },
  typescript: {
    run: ({ run }) => run("pnpm", ["exec", "tsc", "--noEmit"]),
  },
  oxlint: {
    paths: ["."],
    run: ({ paths, run }) => run("pnpm", ["exec", "oxlint", ...paths]),
  },
  oxfmt: {
    paths: ["."],
    run: ({ paths, run }) =>
      run("pnpm", ["exec", "oxfmt", "--check", ...paths]),
  },
  knip: {
    run: ({ run }) => run("pnpm", ["exec", "knip"]),
  },
  prettier: {
    paths: ["."],
    run: ({ root, paths, run }) => {
      const files = select(root, paths, true);
      const ignore = existsSync(join(root, ".prettierignore"))
        ? ["--ignore-path", ".prettierignore"]
        : [];
      if (files.length > 0)
        run("prettier", [
          "--check",
          "--ignore-unknown",
          ...configFile(root, "--config", ".prettierrc.json"),
          ...ignore,
          "--",
          ...files,
        ]);
    },
  },
  "keep-sorted": {
    paths: ["."],
    run: ({ root, paths, run }) => {
      const files = select(root, paths, false).filter(
        (file) =>
          text(root, file) &&
          readFileSync(join(root, file), "utf8").includes(sortedBlock),
      );
      if (files.length > 0) run("keep-sorted", ["--mode", "lint", ...files]);
    },
  },
  ruff: {
    paths: python,
    run: ({ root, paths, run }) => {
      const files = select(root, paths, true);
      if (files.length > 0)
        run("ruff", [
          "check",
          "--no-cache",
          ...configFile(root, "--config", "ruff.toml"),
          "--",
          ...files,
        ]);
    },
  },
  "ruff-format": {
    paths: python,
    run: ({ root, paths, run }) => {
      const files = select(root, paths, true);
      if (files.length > 0)
        run("ruff", [
          "format",
          "--check",
          "--no-cache",
          ...configFile(root, "--config", "ruff.toml"),
          "--",
          ...files,
        ]);
    },
  },
  mypy: {
    paths: python,
    run: ({ root, paths, run }) =>
      // One file at a time, so unrelated scripts never clash as one module.
      each(select(root, paths, true), (file) =>
        run("mypy", [
          ...configFile(root, "--config-file", "mypy.ini"),
          "--cache-dir",
          "/dev/null",
          "--namespace-packages",
          "--explicit-package-bases",
          "--",
          file,
        ]),
      ),
  },
  gofumpt: {
    paths: go,
    run: ({ root, paths, read }) => {
      const files = select(root, paths, true);
      if (files.length === 0) return;
      const unformatted = read("gofumpt", ["-extra", "-l", "--", ...files]);
      if (unformatted.trim() !== "")
        throw new CommandFailure(1, "Go formatting differs");
    },
  },
  goimports: {
    paths: go,
    run: ({ root, paths, read }) => {
      const files = select(root, paths, true);
      if (files.length === 0) return;
      // Group the module's own imports apart from third-party ones.
      const manifest = join(root, "go.mod");
      const module = existsSync(manifest)
        ? /^module\s+(\S+)/m.exec(readFileSync(manifest, "utf8"))?.[1]
        : undefined;
      const unformatted = read(
        "goimports",
        [
          ...(module === undefined ? [] : ["-local", module]),
          "-l",
          "--",
          ...files,
        ],
        { env: { ...goEnvironment, GOPROXY: "off" } },
      );
      if (unformatted.trim() !== "")
        throw new CommandFailure(1, "Go imports differ");
    },
  },
  "golangci-lint": {
    run: ({ root, run }) => {
      // Each module once; `./...` stops at nested modules on its own.
      const modules = select(
        root,
        ["go.mod", "**/go.mod", ...generated],
        false,
      );
      for (const manifest of modules)
        run(
          "golangci-lint",
          [
            "run",
            ...configFile(root, "--config", ".golangci.yml", true),
            "--modules-download-mode",
            "readonly",
            "./...",
          ],
          {
            cwd: join(root, manifest, ".."),
            env: { ...goEnvironment, GOWORK: "off" },
          },
        );
    },
  },
  "clang-format": {
    paths: [
      ...["c", "h", "cpp", "hpp", "cc", "hh", "cxx", "hxx"].map(
        (extension) => `*.${extension}`,
      ),
      ...generated,
    ],
    run: ({ root, paths, run }) => {
      const files = select(root, paths, false).filter((file) =>
        text(root, file),
      );
      if (files.length > 0)
        run("clang-format", [
          "--style=file",
          "--dry-run",
          "--Werror",
          "--",
          ...files,
        ]);
    },
  },
  "clang-tidy": {
    paths: [
      ...["c", "cpp", "cc", "cxx"].map((extension) => `*.${extension}`),
      ...generated,
    ],
    run: ({ root, paths, run }) => {
      const files = select(root, paths, false).filter((file) =>
        text(root, file),
      );
      if (files.length === 0) return;
      // Without an entry clang-tidy guesses flags and reports false results.
      const compiled = compiledFiles(root);
      const missing = files.filter((file) => !compiled.has(join(root, file)));
      if (missing.length > 0)
        throw new CommandFailure(
          1,
          `No compile_commands.json entry for:\n${missing.join("\n")}`,
        );
      // Arguments after `--` would replace the database's compile flags.
      run("clang-tidy", ["-p", ".", ...files]);
    },
  },
  wabt: {
    paths: ["*.wat"],
    run: ({ root, paths, run }) =>
      each(select(root, paths, true), (file) =>
        run("wat2wasm", ["--output=/dev/null", "--", file]),
      ),
  },
  "wasm-tools": {
    paths: ["*.wasm"],
    run: ({ root, paths, run }) =>
      each(select(root, paths, true), (file) =>
        run("wasm-tools", ["validate", "--", file]),
      ),
  },
  opa: {
    paths: ["*.rego"],
    run: ({ root, paths, run }) => {
      const files = select(root, paths, true);
      // Rego files alone, so OPA never loads incidental JSON or YAML as data.
      if (files.some((file) => file.endsWith("_test.rego")))
        run("opa", ["test", "--fail-on-empty", ...files]);
    },
  },
  conftest: {
    // conftest.toml names the policy directory and namespace; the hook's
    // pathspecs pick the inputs, since no default fits every policy.
    paths: [],
    run: ({ root, paths, read }) => {
      const files = paths.length > 0 ? select(root, paths, true) : [];
      if (files.length === 0) return;
      // Conftest's JSON report; a missing count fails the check below.
      const results = JSON.parse(
        read("conftest", ["test", "--output", "json", "--", ...files]),
      ) as {
        successes?: number;
        failures?: unknown[];
        warnings?: unknown[];
        exceptions?: unknown[];
      }[];
      // A wrong namespace evaluates no rule and passes; refuse that.
      const evaluated = results.reduce(
        (total, result) =>
          total +
          (result.successes ?? 0) +
          (result.failures?.length ?? 0) +
          (result.warnings?.length ?? 0) +
          (result.exceptions?.length ?? 0),
        0,
      );
      if (evaluated === 0)
        throw new CommandFailure(1, "Conftest evaluated no policy rule");
    },
  },
};

/** Every check `factory check` knows, in the order it runs the listed ones. */
export const checkNames: readonly string[] = Object.keys(checks);

/**
 * The checks the repository's factory.json lists, in run order. The file is
 * required: without it the repository has not chosen any checks.
 */
function listedChecks(root: string): Set<string> {
  let source: string;
  try {
    source = readFileSync(join(root, factoryConfigFile), "utf8");
  } catch {
    throw new Error(
      `factory check needs ${factoryConfigFile} in the repository root, with a "check" list of checks to run`,
    );
  }
  let config: unknown;
  try {
    config = JSON.parse(source);
  } catch (error) {
    throw new Error(
      `${factoryConfigFile} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (typeof config !== "object" || config === null || Array.isArray(config))
    throw new Error(`${factoryConfigFile} must be a JSON object`);
  const keys = Object.keys(config).filter(
    (key) => !factoryConfigKeys.includes(key),
  );
  if (keys.length > 0)
    throw new Error(
      `${factoryConfigFile} has unknown keys ${keys.join(", ")}; expected ${factoryConfigKeys.join(", ")}`,
    );
  const listed: unknown = "check" in config ? config.check : undefined;
  if (
    !Array.isArray(listed) ||
    !listed.every((name) => typeof name === "string")
  )
    throw new Error(`${factoryConfigFile} needs a "check" list of check names`);
  const unknown = listed.filter((name) => !checkNames.includes(name));
  if (unknown.length > 0)
    throw new Error(
      `${factoryConfigFile} lists unknown checks ${unknown.join(", ")}; expected some of ${checkNames.join(", ")}`,
    );
  return new Set(listed);
}

/** Run the checks factory.json lists; stop at the first failure. */
export function check(options: RepoOptions = {}): void {
  const { only, paths = [] } = options;
  if (only !== undefined && !(only in checks))
    throw new Error(
      `Unknown check ${only}; expected one of ${checkNames.join(", ")}`,
    );
  if (
    paths.length > 0 &&
    (only === undefined || checks[only].paths === undefined)
  )
    throw new Error(
      only === undefined
        ? "Paths need one check name"
        : `${only} takes no paths`,
    );
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
    cwd: options.cwd,
    encoding: "utf8",
  }).trim();
  const listed = listedChecks(root);
  if (only !== undefined && !listed.has(only))
    throw new Error(`${only} is not listed in ${factoryConfigFile}`);
  let current = "";
  const spawn = (
    command: string,
    args: readonly string[],
    { env = {}, cwd = root }: RunOptions,
    capture: boolean,
  ): string => {
    const result = spawnSync(command, args, {
      cwd,
      env: { ...process.env, ...env },
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["inherit", capture ? "pipe" : "inherit", "inherit"],
    });
    if (capture && result.stdout) process.stdout.write(result.stdout);
    if (
      result.error !== undefined &&
      "code" in result.error &&
      result.error.code === "ENOENT"
    )
      throw new Error(
        `${command} is not installed; install it or remove ${current} from ${factoryConfigFile}`,
      );
    if (result.error) throw result.error;
    if (result.signal) {
      process.kill(process.pid, result.signal);
      throw new CommandFailure(130, `${command} was interrupted`);
    }
    if (result.status !== 0)
      throw new CommandFailure(result.status ?? 1, `${command} failed`);
    return capture ? result.stdout : "";
  };
  const run: Context["run"] = (command, args, options = {}) => {
    spawn(command, args, options, false);
  };
  const read: Context["read"] = (command, args, options = {}) =>
    spawn(command, args, options, true);
  for (const [name, task] of Object.entries(checks)) {
    if (only !== undefined ? name !== only : !listed.has(name)) continue;
    current = name;
    task.run({
      root,
      files: options.files,
      paths: paths.length > 0 ? paths : (task.paths ?? []),
      run,
      read,
    });
  }
}
