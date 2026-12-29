import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { TypeScriptPackage } from "../services/list-path-aliases.ts";

/** The name a package.json gives its package, when it gives one. */
function nameIn(file: string): string | undefined {
  const manifest: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (typeof manifest !== "object" || manifest === null) return undefined;
  if (!("name" in manifest) || typeof manifest.name !== "string")
    return undefined;
  return manifest.name;
}

/**
 * Every folder in packages/ts that has a package.json with a name. `root` is
 * the root of the repository; one without packages/ts has none.
 */
export function findTypeScriptPackages(
  root: string,
): readonly TypeScriptPackage[] {
  const packages = join(root, "packages/ts");
  if (!existsSync(packages)) return [];
  return readdirSync(packages, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap(({ name: folder }) => {
      const manifest = join(packages, folder, "package.json");
      const name = existsSync(manifest) ? nameIn(manifest) : undefined;
      return name === undefined ? [] : [{ name, folder }];
    });
}
