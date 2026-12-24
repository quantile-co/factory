import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("Test runs `pnpm run test` without the signer's token request and forwards failure", () => {
  const root = mkdtempSync(join(tmpdir(), "factory-worker-test-"));
  try {
    const pnpm = join(root, "pnpm");
    writeFileSync(
      pnpm,
      `#!${process.execPath}\nif (process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN) process.exit(80);\nprocess.exit(process.argv.slice(2).join(" ") === "run test" ? 17 : 81);\n`,
    );
    chmodSync(pnpm, 0o755);
    const result = spawnSync(
      "bun",
      [
        "--no-env-file",
        "--config=/dev/null",
        "--no-install",
        fileURLToPath(new URL("../../index.ts", import.meta.url)),
        "test",
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${root}:${process.env.PATH}`,
          RUNNER_TEMP: root,
          GITHUB_REPOSITORY: "quantile-co/factory",
          GITHUB_REPOSITORY_OWNER: "quantile-co",
          GITHUB_RUN_ID: "1",
          GITHUB_SHA: "a".repeat(40),
          GITHUB_WORKFLOW_REF:
            "quantile-co/factory/.github/workflows/test.yaml@refs/heads/main",
          GITHUB_WORKSPACE: root,
          QUANTILE_FACTORY_NIX_CACHE: "",
          ACTIONS_ID_TOKEN_REQUEST_TOKEN: "fixture-private",
        },
      },
    );
    expect(result.status, result.stderr).toBe(17);
    expect(result.stdout + result.stderr).not.toContain("fixture-private");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
