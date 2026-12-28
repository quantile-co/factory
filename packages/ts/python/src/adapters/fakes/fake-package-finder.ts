// A PackageFinder for tests: the packages and the horizontal list it is given.
import type {
  FoundPackages,
  PackageFinder,
} from "../../services/package-finder.ts";
import type { PythonPackage } from "../../types/python-package.ts";

export class FakePackageFinder implements PackageFinder {
  packages: PythonPackage[] = [];
  horizontal: string[] = [];

  find(): FoundPackages {
    return { packages: this.packages, horizontal: this.horizontal };
  }
}
