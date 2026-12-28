// The files Renovate's commits may and may not change without an owner.
import { factoryConfigFile, matchesAny } from "./protected-files.ts";

/** The only files the factory app lets a marked Renovate commit change. */
const dependencyFiles: readonly string[] = [
  "**/package.json",
  "**/pnpm-lock.yaml",
  "**/pnpm-workspace.yaml",
  "**/flake.lock",
];

export function isDependencyFile(path: string): boolean {
  return matchesAny(path, dependencyFiles);
}

/**
 * Renovate's own configuration, and factory.json, which picks the checks and
 * the repository's protected paths, need an owner even in a Renovate push.
 */
const renovateConfigFiles: readonly string[] = [
  factoryConfigFile,
  "**/renovate.json",
  "**/renovate.json5",
  "**/.renovaterc*",
  ".github/workflows/renovate.yaml",
  "etc/github/workflows/renovate.yaml",
  "etc/renovate/**",
  "nix/renovate/**",
];

export function isRenovateConfig(path: string): boolean {
  return matchesAny(path, renovateConfigFiles);
}
