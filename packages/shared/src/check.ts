// The reward hack check.

/**
 * Files a change could edit to game the checks instead of passing them, such
 * as check configs, hooks and dependency pins. The quantile-factory GitHub
 * App's Reward hack check holds a change to them until an owner allows it,
 * using the copy compiled into the factory app's production release, so a
 * commit cannot change its own rule. The Amp factory plugin (amp.ts) bundles
 * this copy to warn agents as they edit. First version: whole files, tests
 * excluded (#186).
 */
export const rewardHackFiles = [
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
  "**/sonar-project.properties",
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
  "**/.pre-commit-config.yaml",
  "**/turbo.json",
  ".github/**",
  ".agents/**",
  ".amp/settings.json",
  ".amp/plugins/**",
  ".envrc",
  "apps/repo/**",
  "apps/github/**",
  "nix/**",
  "etc/**",
  // Policies, baselines and thresholds.
  "**/*.rego",
  "policy/**",
  // The factory app and this rule.
  "apps/web/**",
  "packages/shared/**",
];

/** Renovate's own configuration needs an owner even in a Renovate push. */
export const renovateConfigFiles = [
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

export function isRewardHackFile(path: string): boolean {
  if (isRenovateConfig(path)) return true;
  return matchesAny(path, rewardHackFiles) && !matchesAny(path, testFiles);
}

/** The quantile-renovate app's bot account. */
export const renovateBot = { login: "quantile-renovate[bot]", id: 366835745 };

export interface Commit {
  readonly sha: string;
  readonly author: { readonly login: string; readonly id: number } | null;
  readonly committer: { readonly login: string } | null;
  readonly commit: { readonly verification: { readonly verified: boolean } };
}

/**
 * A commit Renovate made through platformCommit: GitHub signed it (committer
 * web-flow) for the bot's own installation token. A person with write access
 * can set the bot as author through the API, but GitHub then leaves the
 * commit unsigned, and their own signed commit names them as committer.
 */
export function isRenovateCommit(commit: Commit): boolean {
  return (
    commit.commit.verification.verified &&
    commit.author?.login === renovateBot.login &&
    commit.author.id === renovateBot.id &&
    commit.committer?.login === "web-flow"
  );
}

export interface Change {
  /** Paths changed since the default branch, including renamed-from paths. */
  readonly files: readonly string[];
  readonly commits: readonly Commit[];
  /** GitHub returned only part of the comparison. */
  readonly truncated: boolean;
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

export function evaluate({ files, commits, truncated }: Change): Verdict {
  if (truncated)
    return {
      conclusion: "action_required",
      title: "An owner must allow this change",
      summary:
        "GitHub returned only part of this comparison, so it cannot list every changed file.",
    };
  const gated = files.filter(isRewardHackFile);
  if (gated.length === 0)
    return {
      conclusion: "success",
      title: "No check files changed",
      summary:
        "No file that could game the checks changed since the default branch.",
    };
  const renovate = commits.length > 0 && commits.every(isRenovateCommit);
  const renovateConfig = gated.filter(isRenovateConfig);
  if (renovate && renovateConfig.length === 0)
    return {
      conclusion: "success",
      title: "Verified Renovate update",
      summary: `Every new commit is a verified quantile-renovate commit, so these files need no owner:\n\n${listed(gated)}`,
    };
  return {
    conclusion: "action_required",
    title: "An owner must allow this change",
    summary: `${renovate ? "Renovate changed its own configuration" : "This change touches files that could game the checks"}. An organization owner must allow it:\n\n${listed(renovate ? renovateConfig : gated)}`,
  };
}
