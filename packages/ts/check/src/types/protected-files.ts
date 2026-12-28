// Which files Check squared holds for an owner. A repository lists its own
// in factory.json; Factory itself fixes only that file, so a change cannot
// remove its own protection.

/**
 * The factory command's one configuration, at the repository root: "check"
 * lists the checks `factory check` runs, and "check-squared" holds the
 * repository's protected paths. Check squared reads it from the default
 * branch, never from the change it evaluates, so a change cannot unprotect
 * the files it edits.
 */
export const factoryConfigFile = "factory.json";

/** The only keys factoryConfigFile may have, so a misspelled one fails. */
export const factoryConfigKeys: readonly string[] = ["check", "check-squared"];

/**
 * The protected paths in a factoryConfigFile: none without a "check-squared"
 * key, and undefined when the file is not a JSON object of factoryConfigKeys
 * or "check-squared" is not exactly an object with a protectedPaths array of
 * strings. The key can only add paths: nothing in it exempts a file.
 */
export function parseProtectedPaths(
  text: string,
): readonly string[] | undefined {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (
    typeof file !== "object" ||
    file === null ||
    Array.isArray(file) ||
    !Object.keys(file).every((key) => factoryConfigKeys.includes(key))
  )
    return undefined;
  if (!("check-squared" in file)) return [];
  const config: unknown = file["check-squared"];
  if (
    typeof config !== "object" ||
    config === null ||
    Object.keys(config).join(",") !== "protectedPaths" ||
    !("protectedPaths" in config)
  )
    return undefined;
  const paths: unknown = config.protectedPaths;
  if (!Array.isArray(paths)) return undefined;
  const strings = paths.filter((path) => typeof path === "string");
  return strings.length === paths.length ? strings : undefined;
}

const testFiles = [
  "**/*.test.*",
  "**/*.spec.*",
  "**/__tests__/**",
  "**/tests/**",
];

/**
 * "**" spans any directories and "*" any characters within one name. Unlike
 * Node's matchesGlob, both match dot files and dot directories such as .github.
 */
function glob(pattern: string): RegExp {
  const source = pattern
    .split(/(\*\*\/|\/\*\*|\*)/u)
    .map((part) => {
      if (part === "**/") return "(?:.*/)?";
      if (part === "/**") return "/.*";
      if (part === "*") return "[^/]*";
      return part.replaceAll(/[.+?^${}()|[\]\\]/gu, String.raw`\$&`);
    })
    .join("");
  return new RegExp(`^${source}$`, "u");
}

/** Whether `path` matches one of `patterns`. */
export function matchesAny(path: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => glob(pattern).test(path));
}

/**
 * Whether a change to `path` needs an owner: factoryConfigFile always, and
 * every path the repository protects except its tests.
 */
export function isProtected(
  path: string,
  protectedPaths: readonly string[] = [],
): boolean {
  if (path === factoryConfigFile) return true;
  return matchesAny(path, protectedPaths) && !matchesAny(path, testFiles);
}
