// One Python package of a repository, as the rule lists need to know it.
// A package in apps/py/ is an app. The root pyproject.toml lists the
// horizontal domains. Every other package in packages/py/ is a vertical
// domain.
import { AppError } from "@quantile-co/factory-utils/errors.ts";

export type Tier = "app" | "vertical" | "horizontal";

export interface PythonPackage {
  /** The name code imports it by, such as `acme_anomalies`. */
  readonly module: string;
  /** Its folder from the repository's root, such as `packages/py/anomalies`. */
  readonly folder: string;
  readonly tier: Tier;
  /** The folders at the top of the module: `types`, `services`, `_adapters`. */
  readonly folders: readonly string[];
  /** Its fakes folder as a module, such as `acme_anomalies._adapters.fakes`. */
  readonly fakes?: string;
}

/** The module a project named `name` in its pyproject.toml is imported as. */
export function moduleName(name: string): string {
  return name.replaceAll("-", "_");
}

/**
 * `found` with each package `horizontal` names placed in the horizontal
 * tier, sorted by module. Fails when the list names a package nobody found.
 */
export function placePackages(
  found: readonly PythonPackage[],
  horizontal: readonly string[],
): PythonPackage[] {
  const unknown = horizontal.filter(
    (module) => !found.some((item) => item.module === module),
  );
  if (unknown.length > 0)
    throw new AppError(
      "invalid",
      `pyproject.toml lists horizontal domains that don't exist: ${[...unknown].sort().join(", ")}`,
    );
  return found
    .map((item): PythonPackage =>
      horizontal.includes(item.module) ? { ...item, tier: "horizontal" } : item,
    )
    .sort((a, b) => (a.module < b.module ? -1 : 1));
}
