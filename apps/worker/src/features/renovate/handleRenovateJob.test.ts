import { expect, it } from "vitest";
import {
  batchConfig,
  bisect,
  candidates,
  type Candidate,
} from "./handleRenovateJob.ts";

const candidate = (branchName: string): Candidate => ({
  branchName,
  sha: branchName,
  upgrades: [],
});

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

it("splits failing batches depth first until each bad update fails alone", async () => {
  const merged: string[][] = [];
  const failing = await bisect(
    ["a", "b", "c", "d"].map(candidate),
    async (group) => {
      const names = group.map((c) => c.branchName);
      merged.push(names);
      return !names.includes("b") && !names.includes("c");
    },
  );
  expect(failing.map((c) => c.branchName)).toEqual(["b", "c"]);
  // Each half is rebuilt from the main the previous half left.
  expect(merged).toEqual([
    ["a", "b", "c", "d"],
    ["a", "b"],
    ["a"],
    ["b"],
    ["c", "d"],
    ["c"],
    ["d"],
  ]);
});
