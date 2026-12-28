// An Upgrader for tests: each pass answers from a script, by the pass's
// name, and is recorded.
import type { Pass, PassResult, Upgrader } from "../../services/upgrader.ts";
import type { Report, Upgrade } from "../../types/upgrade.ts";

/** A log line Renovate writes when it commits to a branch. */
export function created(branch: string, commitSha: string): string {
  return JSON.stringify({ msg: "Branch created", branch, commitSha });
}

/** A report with one update per branch, named after the branch. */
export function report(...branches: readonly string[]): string {
  const upgrades = (branch: string): Upgrade[] => [
    { depName: branch, packageFile: "package.json" },
  ];
  const value: Report = {
    repositories: {
      "quantile-co/factory": {
        branches: branches.map((branchName) => ({
          branchName,
          upgrades: upgrades(branchName),
        })),
      },
    },
  };
  return JSON.stringify(value);
}

export class FakeUpgrader implements Upgrader {
  /** Each pass run, in order. */
  readonly passes: Pass[] = [];
  readonly #answer: (pass: Pass) => Partial<PassResult>;

  /** `answer` gives what a pass leaves; the rest is a clean, empty pass. */
  constructor(answer: (pass: Pass) => Partial<PassResult> = () => ({})) {
    this.#answer = answer;
  }

  async run(pass: Pass): Promise<PassResult> {
    this.passes.push(pass);
    return {
      status: 0,
      timedOut: false,
      log: "",
      report: report(),
      ...this.#answer(pass),
    };
  }
}
