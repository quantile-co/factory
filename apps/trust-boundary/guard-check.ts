#!/usr/bin/env node
// Early feedback for local hooks and Check: lists the guarded files changed
// since origin/main, which the deployed guard will hold for an owner's
// approval. It never fails; the guard app on main is the enforcement (#186).
import { execFileSync } from "node:child_process";
import { isGuarded } from "./api/_lib/guard.ts";

const git = (...args: readonly string[]) =>
  execFileSync("git", args, { encoding: "utf8" }).trim();

let files: string[];
try {
  files = git("diff", "--name-only", "--no-renames", "origin/main...HEAD")
    .split("\n")
    .filter(Boolean);
} catch {
  console.warn("Guard: no origin/main to compare with, so nothing to report.");
  process.exit(0);
}
const guarded = files.filter(isGuarded);
if (guarded.length > 0)
  console.warn(
    [
      "Guard: an organization owner must approve this change on main, unless every new commit is a verified quantile-renovate commit:",
      ...guarded.map((path) => `  ${path}`),
    ].join("\n"),
  );
