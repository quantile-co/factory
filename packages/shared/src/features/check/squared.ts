// Check squared: the check on the checks.

/**
 * Files a change could edit to game the checks instead of passing them, such
 * as check configs, hooks and dependency pins. The quantile-factory GitHub
 * App's Check squared holds a change to them until an owner allows it,
 * using the copy compiled into the factory app's production release, so a
 * commit cannot change its own rule. This floor applies to every repository;
 * each repository adds its own paths in factoryConfigFile. The Amp plugin,
 * @quantile-co/factory-amp, bundles this copy to warn agents as they edit.
 * First version: whole files, tests excluded (#186, #212).
 */
export const checkSquaredFiles = [
  // Package manager and dependency pins.
  "**/package.json",
  "**/pnpm-lock.yaml",
  "**/pnpm-workspace.yaml",
  "**/flake.nix",
  "**/flake.lock",
  // Linter, formatter, scanner and metric configuration.
  "**/biome.json",
  "**/biome.jsonc",
  ".biome/**",
  "**/.oxlintrc*",
  "**/oxlint*.json",
  "**/.oxfmtrc*",
  ".oxlint/**",
  ".semgrep/**",
  "**/.gitleaks.toml",
  "**/typos.toml",
  "**/_typos.toml",
  "**/.vale.ini",
  ".vale/**",
  "**/.yamllint*",
  "**/.markdownlint*",
  "**/.shellcheckrc",
  "**/trivy.yaml",
  "**/tsconfig*.json",
  "**/.editorconfig",
  "**/.editorconfig-checker.json",
  "**/taplo.toml",
  "**/statix.toml",
  "**/.cz.toml",
  "**/knip.json",
  "**/vite.config.*",
  "**/vitest.config.*",
  "**/.dependency-cruiser*",
  "**/.codecharta*",
  // Ignore and suppression files.
  "**/.*ignore",
  // How checks run.
  ".husky/**",
  "**/turbo.json",
  ".github/**",
  ".agents/**",
  ".amp/settings.json",
  ".amp/plugins/**",
  ".envrc",
  "apps/worker/**",
  "nix/**",
  // Policies, baselines and thresholds.
  "**/*.rego",
  "policy/**",
];

/**
 * The factory command's one configuration, at the repository root: "check"
 * lists the checks `factory check` runs, and "check-squared" holds the
 * repository's own protected paths, added to the floor. Check squared reads it
 * from the default branch, never from the change it evaluates, so a change
 * cannot unprotect the files it edits.
 */
export const factoryConfigFile = "factory.json";

/** The only keys factoryConfigFile may have, so a misspelled one fails. */
export const factoryConfigKeys = ["check", "check-squared"];

/**
 * The protected paths in a factoryConfigFile: none without a "check-squared"
 * key, and undefined when the file is not a JSON object of factoryConfigKeys
 * or "check-squared" is not exactly an object with a protectedPaths array of
 * strings. The key can
 * only add paths: nothing in it removes a floor path or exempts a file.
 */
export function parseProtectedPaths(
  text: string,
): readonly string[] | undefined {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (
    typeof file !== "object" ||
    file === null ||
    Array.isArray(file) ||
    !Object.keys(file).every((key) => factoryConfigKeys.includes(key))
  )
    return undefined;
  if (!("check-squared" in file)) return [];
  const config: unknown = file["check-squared"];
  if (
    typeof config !== "object" ||
    config === null ||
    Object.keys(config).join() !== "protectedPaths" ||
    !("protectedPaths" in config)
  )
    return undefined;
  const paths: unknown = config.protectedPaths;
  if (!Array.isArray(paths)) return undefined;
  const strings = paths.filter((path) => typeof path === "string");
  return strings.length === paths.length ? strings : undefined;
}

/**
 * Renovate's own configuration, and factory.json, which picks the checks and
 * the repository's protected paths, need an owner even in a Renovate push.
 */
export const renovateConfigFiles = [
  factoryConfigFile,
  "**/renovate.json",
  "**/renovate.json5",
  "**/.renovaterc*",
  ".github/workflows/renovate.yaml",
  "etc/github/workflows/renovate.yaml",
  "etc/renovate/**",
  "nix/renovate/**",
];

const testFiles = [
  "**/*.test.*",
  "**/*.spec.*",
  "**/__tests__/**",
  "**/tests/**",
];

/**
 * "**" spans any directories and "*" any characters within one name. Unlike
 * Node's matchesGlob, both match dot files and dot directories such as .github.
 */
function glob(pattern: string) {
  const source = pattern
    .split(/(\*\*\/|\/\*\*|\*)/)
    .map((part) => {
      if (part === "**/") return "(?:.*/)?";
      if (part === "/**") return "/.*";
      if (part === "*") return "[^/]*";
      return part.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
    })
    .join("");
  return new RegExp(`^${source}$`);
}

const matchesAny = (path: string, patterns: readonly string[]) =>
  patterns.some((pattern) => glob(pattern).test(path));

export function isRenovateConfig(path: string): boolean {
  return matchesAny(path, renovateConfigFiles);
}

/** The only files the factory app lets a marked Renovate commit change. */
export const dependencyFiles = [
  "**/package.json",
  "**/pnpm-lock.yaml",
  "**/pnpm-workspace.yaml",
  "**/flake.lock",
];

export function isDependencyFile(path: string): boolean {
  return matchesAny(path, dependencyFiles);
}

/** Whether a change to path needs an owner, given the repository's additions. */
export function isCheckSquaredFile(
  path: string,
  protectedPaths: readonly string[] = [],
): boolean {
  if (isRenovateConfig(path)) return true;
  return (
    matchesAny(path, [...checkSquaredFiles, ...protectedPaths]) &&
    !matchesAny(path, testFiles)
  );
}

/** The account GitHub records for commits made with a workflow's job token. */
export const githubActionsBot = { login: "github-actions[bot]", id: 41898282 };

export interface Commit {
  readonly sha: string;
  readonly author: { readonly login: string; readonly id: number } | null;
  readonly committer: { readonly login: string } | null;
  readonly commit: { readonly verification: { readonly verified: boolean } };
}

/**
 * A commit made through the API with a workflow's job token: GitHub signed
 * it (committer web-flow) as github-actions[bot]. Any workflow in the
 * repository can make one, so only the factory app's Renovate mark tells
 * Renovate's commits apart.
 */
export function isJobTokenCommit(commit: Commit): boolean {
  return (
    commit.commit.verification.verified &&
    commit.author?.login === githubActionsBot.login &&
    commit.author.id === githubActionsBot.id &&
    commit.committer?.login === "web-flow"
  );
}

export interface Change {
  /** Paths changed since the default branch, including renamed-from paths. */
  readonly files: readonly string[];
  readonly commits: readonly Commit[];
  /** Commits the factory app marked as made by Renovate's main workflow. */
  readonly marked: ReadonlySet<string>;
  /** GitHub returned only part of the comparison. */
  readonly truncated: boolean;
  /**
   * The default branch's factoryConfigFile paths: empty without the file,
   * undefined when the file is invalid.
   */
  readonly protectedPaths: readonly string[] | undefined;
}

export interface Verdict {
  readonly conclusion: "success" | "action_required";
  readonly title: string;
  readonly summary: string;
}

const listed = (paths: readonly string[]) =>
  paths
    .slice(0, 50)
    .map((path) => `- \`${path}\``)
    .concat(paths.length > 50 ? [`- and ${paths.length - 50} more`] : [])
    .join("\n");

export function evaluate({
  files,
  commits,
  marked,
  truncated,
  protectedPaths,
}: Change): Verdict {
  if (truncated)
    return {
      conclusion: "action_required",
      title: "An owner must allow this change",
      summary:
        "GitHub returned only part of this comparison, so it cannot list every changed file.",
    };
  if (protectedPaths === undefined)
    return {
      conclusion: "action_required",
      title: "An owner must allow this change",
      summary: `\`${factoryConfigFile}\` on the default branch is not a JSON object of only \`check\` and \`check-squared\`, where \`check-squared\` is an object with only a \`protectedPaths\` array of strings, so Check squared cannot tell which files this repository protects.`,
    };
  const gated = files.filter((path) =>
    isCheckSquaredFile(path, protectedPaths),
  );
  if (gated.length === 0)
    return {
      conclusion: "success",
      title: "No check files changed",
      summary:
        "No file that could game the checks changed since the default branch.",
    };
  const renovate =
    commits.length > 0 &&
    commits.every(
      (commit) => isJobTokenCommit(commit) && marked.has(commit.sha),
    );
  const renovateConfig = gated.filter(isRenovateConfig);
  if (renovate && renovateConfig.length === 0)
    return {
      conclusion: "success",
      title: "Verified Renovate update",
      summary: `Every new commit is a verified commit from Renovate's main workflow, so these files need no owner:\n\n${listed(gated)}`,
    };
  return {
    conclusion: "action_required",
    title: "An owner must allow this change",
    summary: `${renovate ? "Renovate changed its own configuration" : "This change touches files that could game the checks"}. An organization owner must allow it:\n\n${listed(renovate ? renovateConfig : gated)}`,
  };
}
