// `factory python rules`: find the repository's Python packages, work out
// the lists Import Linter and Ruff need, and write the ones that are out of
// date. With `check`, write nothing and fail if any is.
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import { placePackages } from "../types/python-package.ts";
import { settingName } from "../types/setting.ts";
import { banFakes } from "./ban-fakes.ts";
import { listContractSettings } from "./list-contract-settings.ts";
import type { PackageFinder } from "./package-finder.ts";
import type { SettingsWriter } from "./settings-writer.ts";

export interface WriteRulesDeps {
  readonly finder: PackageFinder;
  readonly writer: SettingsWriter;
  readonly log: (message: string) => void;
}

export function writeRules(
  { finder, writer, log }: WriteRulesDeps,
  { check }: { readonly check: boolean },
): void {
  const { packages: found, horizontal } = finder.find();
  const packages = placePackages(found, horizontal);
  // A repository with no Python has no lists to keep.
  if (packages.length === 0) return;
  const outdated = writer.outdated([
    ...listContractSettings(packages),
    ...banFakes(packages),
  ]);
  if (outdated.length === 0) return;
  const names = outdated.map(settingName);
  if (check)
    throw new AppError(
      "failed",
      `The Python rules are out of date:\n${names.map((name) => `  ${name}`).join("\n")}\nRun: factory python rules`,
    );
  writer.write(outdated);
  for (const name of names) log(`Wrote ${name}`);
}
