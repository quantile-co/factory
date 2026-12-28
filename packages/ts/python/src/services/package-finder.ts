// Where a repository's Python packages are found.
import type { PythonPackage } from "../types/python-package.ts";

/** What a repository holds, before the horizontal domains are placed. */
export interface FoundPackages {
  /** Every package in apps/py/ and packages/py/, as an app or a vertical domain. */
  readonly packages: readonly PythonPackage[];
  /** The modules the root pyproject.toml lists as horizontal domains. */
  readonly horizontal: readonly string[];
}

export interface PackageFinder {
  /** No packages for a repository with no root pyproject.toml. */
  readonly find: () => FoundPackages;
}
