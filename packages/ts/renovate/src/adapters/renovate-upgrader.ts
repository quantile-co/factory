// The Upgrader that runs Renovate's own command line. The job's step runs
// in the repository's dev shell, so Renovate updates lockfiles with the
// repository's own pnpm and Nix. A pass takes a minute or two; a hung one is
// stopped after 15 minutes instead of holding the job to its limit.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Pass, PassResult, Upgrader } from "../services/upgrader.ts";
import { batchBranch, batchConfig } from "../types/upgrade.ts";

export interface RenovateUpgraderOptions {
  /** The renovate command. */
  readonly renovate: string;
  /** Where each pass leaves its log, report and batch config. */
  readonly directory: string;
  /** The environment Renovate starts from, with the workflow's settings. */
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  /** How long a pass may take, in milliseconds; 15 minutes by default. */
  readonly timeout?: number;
}

export class RenovateUpgrader implements Upgrader {
  readonly #options: RenovateUpgraderOptions;

  constructor(options: RenovateUpgraderOptions) {
    this.#options = options;
  }

  async run({ name, batch }: Pass): Promise<PassResult> {
    const { renovate, directory, environment } = this.#options;
    const log = join(directory, `renovate-${name}.ndjson`);
    const report = join(directory, `report-${name}.json`);
    writeFileSync(log, "");
    const batchEnvironment: NodeJS.ProcessEnv = {};
    if (batch !== undefined) {
      const config = join(directory, `${name}.json`);
      writeFileSync(config, JSON.stringify(batchConfig(batch)));
      batchEnvironment.RENOVATE_X_STATIC_REPO_CONFIG_FILE = config;
      batchEnvironment.RENOVATE_CHECKED_BRANCHES = batchBranch;
    }
    const child = spawn(renovate, {
      stdio: "inherit",
      env: {
        ...environment,
        ...batchEnvironment,
        LOG_FILE: log,
        RENOVATE_REPORT_TYPE: "file",
        RENOVATE_REPORT_PATH: report,
      },
    });
    let timedOut = false;
    const stop = setTimeout(
      () => {
        timedOut = true;
        child.kill("SIGTERM");
        setTimeout(() => child.kill("SIGKILL"), 60_000).unref();
      },
      this.#options.timeout ?? 15 * 60_000,
    );
    const status = await new Promise<number>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (code) => {
        resolve(code ?? 1);
      });
    }).finally(() => {
      clearTimeout(stop);
    });
    return {
      status,
      timedOut,
      log: readFileSync(log, "utf8"),
      report: existsSync(report) ? readFileSync(report, "utf8") : undefined,
    };
  }
}
