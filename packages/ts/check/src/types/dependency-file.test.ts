import { expect, it } from "vitest";
import { isDependencyFile, isRenovateConfig } from "./dependency-file.ts";

it("counts only package manifests and lockfiles as dependency files", () => {
  for (const path of [
    "package.json",
    "apps/ts/web/package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "flake.lock",
    "nix/flake/fixtures/flake.lock",
  ])
    expect(isDependencyFile(path), path).toBe(true);
  for (const path of [
    "package.json.bak",
    "flake.nix",
    "build.sh",
    "packages/ts/caches/src/services/sign.ts",
    ".github/workflows/renovate.yaml",
  ])
    expect(isDependencyFile(path), path).toBe(false);
});

it("counts Renovate's own configuration and factory.json as Renovate config", () => {
  for (const path of [
    "factory.json",
    "renovate.json",
    ".github/renovate.json",
    ".github/renovate.json5",
    ".renovaterc",
    ".renovaterc.json",
    ".github/workflows/renovate.yaml",
    "etc/github/workflows/renovate.yaml",
    "etc/renovate/renovate.json",
    "nix/renovate/default.nix",
  ])
    expect(isRenovateConfig(path), path).toBe(true);
  for (const path of [
    "package.json",
    ".github/workflows/check.yaml",
    "docs/factory.json",
    "packages/ts/renovate/src/jobs/renovate-job.ts",
  ])
    expect(isRenovateConfig(path), path).toBe(false);
});
