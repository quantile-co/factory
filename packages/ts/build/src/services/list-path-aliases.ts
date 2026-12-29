/** A TypeScript package in packages/ts: its name in package.json and the name of its folder. */
export interface TypeScriptPackage {
  readonly name: string;
  readonly folder: string;
}

type Aliases = Readonly<Record<string, readonly string[]>>;

/**
 * One path alias for each package, for the "paths" setting of a tsconfig:
 * "@org/traces/*" means "./packages/ts/traces/src/*".
 *
 * The "exports" of each package.json already say this, and TypeScript and Node read it there.
 * Tools that read source without running it (CodeCharta) read tsconfig paths and not exports,
 * so the same fact is written here a second time, by a generator.
 */
export function listPathAliases(
  packages: readonly TypeScriptPackage[],
): Aliases {
  const sorted = packages.toSorted((one, other) =>
    one.name.localeCompare(other.name),
  );
  return Object.fromEntries(
    sorted.map(({ name, folder }) => [
      `${name}/*`,
      [`./packages/ts/${folder}/src/*`],
    ]),
  );
}

/** The file the aliases are written to, in the root of the repository. tsconfig.base.json extends it. */
export const pathsFile = "tsconfig.paths.json";

/** The longest line the formatter leaves on one line. */
const printWidth = 80;

/** One alias as the formatter writes it: on one line when it fits, with its comma. */
function entry(
  alias: string,
  targets: readonly string[],
  last: boolean,
): string {
  const comma = last ? "" : ",";
  const list = targets.map((target) => JSON.stringify(target));
  const line = `      ${JSON.stringify(alias)}: [${list.join(", ")}]${comma}`;
  if (line.length <= printWidth) return line;
  const broken = list.map((target) => `        ${target}`).join(",\n");
  return `      ${JSON.stringify(alias)}: [\n${broken}\n      ]${comma}`;
}

/** The whole text of tsconfig.paths.json, as the formatter would leave it. */
export function writePathAliases(aliases: Aliases): string {
  const entries = Object.entries(aliases);
  const lines = entries.map(([alias, targets], index) =>
    entry(alias, targets, index === entries.length - 1),
  );
  const paths = lines.length === 0 ? "{}" : `{\n${lines.join("\n")}\n    }`;
  return `{
  // factory build config writes this file: one alias for each package in
  // packages/ts. Tools that read source without running it, such as
  // CodeCharta, find a package through "paths" and not through the "exports"
  // of its package.json.
  "compilerOptions": {
    "paths": ${paths}
  }
}
`;
}
