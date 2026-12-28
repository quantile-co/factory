import { expect, it } from "vitest";
import { batchConfig, candidates, committed, parseReport } from "./upgrade.ts";

it("pins a batch to the exact versions and digests that passed Check", () => {
  const config = batchConfig([
    {
      branchName: "renovate/vitest",
      sha: "1",
      upgrades: [
        {
          depName: "vitest",
          packageFile: "package.json",
          updateType: "minor",
          newVersion: "4.1.0+build.2",
          // A version update with a digest pins the version alone.
          newDigest: "sha256:1",
        },
      ],
    },
    {
      branchName: "renovate/nixpkgs",
      sha: "2",
      upgrades: [
        {
          depName: "nixpkgs",
          packageFile: "flake.nix",
          updateType: "digest",
          newVersion: "nixos-unstable",
          newDigest: "abc",
        },
      ],
    },
  ]);
  expect(config).toEqual({
    mode: "silent",
    pruneStaleBranches: false,
    // Security updates join the batch too.
    vulnerabilityAlerts: { groupName: "checked dependencies" },
    packageRules: [
      { matchPackageNames: ["*"], enabled: false },
      {
        matchJsonata: ['depName = "vitest" and packageFile = "package.json"'],
        enabled: true,
        minimumReleaseAge: null,
        allowedVersions: "/^4\\.1\\.0\\+build\\.2$/",
      },
      expect.objectContaining({
        matchJsonata: [
          'depName = "vitest" and packageFile = "package.json" and updateType = "minor" and newVersion = "4.1.0+build.2" and newDigest = "sha256:1"',
        ],
        groupName: "checked dependencies",
      }),
      // A digest update keeps its branch, so only its digest is pinned.
      {
        matchJsonata: ['depName = "nixpkgs" and packageFile = "flake.nix"'],
        enabled: true,
        minimumReleaseAge: null,
      },
      {
        matchJsonata: [
          'depName = "nixpkgs" and packageFile = "flake.nix" and $exists(newDigest) and newDigest != "abc"',
        ],
        enabled: false,
      },
      expect.objectContaining({
        matchJsonata: [
          'depName = "nixpkgs" and packageFile = "flake.nix" and updateType = "digest" and newVersion = "nixos-unstable" and newDigest = "abc"',
        ],
      }),
    ],
  });
});

it("batches only branches the report knows, not held back or workflow-file updates", () => {
  const report = {
    repositories: {
      "quantile-co/factory": {
        branches: [
          {
            branchName: "renovate/a",
            upgrades: [{ depName: "a", packageFile: "package.json" }],
          },
          {
            branchName: "renovate/held",
            upgrades: [{ depName: "h", packageFile: "package.json" }],
          },
          {
            branchName: "renovate/actions",
            upgrades: [
              { depName: "x", packageFile: "package.json" },
              { depName: "y", packageFile: ".github/workflows/check.yaml" },
            ],
          },
        ],
      },
    },
  };
  const log = [
    {
      msg: "Branch updating is skipped because internalChecksFilter was not met",
      branch: "renovate/held",
    },
    { msg: "Branch created", branch: "renovate/a", commitSha: "old" },
  ]
    .map((line) => JSON.stringify(line))
    .join("\n");
  expect(
    candidates(report, log, [
      ["renovate/a", "new"],
      ["renovate/held", "h"],
      ["renovate/actions", "w"],
      ["renovate/gone", "g"],
    ]),
  ).toEqual([
    {
      branchName: "renovate/a",
      sha: "new",
      upgrades: [{ depName: "a", packageFile: "package.json" }],
    },
  ]);
});

it("lists each branch Renovate created or updated, in the log's order", () => {
  const log = [
    { msg: "Branch created", branch: "renovate/a", commitSha: "1" },
    { msg: "Repository finished" },
    { msg: "Branch updated", branch: "renovate/batch", commitSha: "2" },
    { msg: "Branch updated", branch: "renovate/batch", commitSha: "3" },
  ]
    .map((line) => JSON.stringify(line))
    .join("\n");
  expect(committed(`${log}\n\n`)).toEqual([
    ["renovate/a", "1"],
    ["renovate/batch", "2"],
    ["renovate/batch", "3"],
  ]);
  expect(committed("")).toEqual([]);
});

it("keeps only the five fields of an upgrade that a batch is pinned by", () => {
  const report = parseReport(
    JSON.stringify({
      repositories: {
        "quantile-co/factory": {
          branches: [
            {
              branchName: "renovate/a",
              upgrades: [
                {
                  depName: "a",
                  packageFile: "package.json",
                  updateType: "minor",
                  newVersion: "2.0.0",
                  newDigest: null,
                  releaseTimestamp: "2026-01-01",
                },
              ],
            },
          ],
        },
      },
    }),
  );
  expect(candidates(report, "", [["renovate/a", "1"]])).toEqual([
    {
      branchName: "renovate/a",
      sha: "1",
      upgrades: [
        {
          depName: "a",
          packageFile: "package.json",
          updateType: "minor",
          newVersion: "2.0.0",
          newDigest: null,
        },
      ],
    },
  ]);
});
