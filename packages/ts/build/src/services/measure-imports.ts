/** What the imports say about one file. The Python side writes the same columns. */
export interface ImportNumbers {
  readonly path: string;
  readonly import_dependents: number;
  readonly import_dependencies: number;
  /** 0 means nothing it depends on can change it; 100 means nothing depends on it. */
  readonly import_instability: number;
  readonly third_party_imports: number;
  /** Imports that bring in only a type. TypeScript only. */
  readonly type_only_imports: number;
}

/** The part of Dependency Cruiser's result this needs. */
export interface CruisedModule {
  readonly source: string;
  readonly dependents: readonly string[];
  readonly dependencies: readonly {
    readonly module: string;
    readonly resolved: string;
    readonly dependencyTypes: readonly string[];
  }[];
}

const ours = (path: string) =>
  /^(apps|packages)\/ts\//.test(path) && !path.includes("/node_modules/");
const library = (specifier: string) =>
  specifier.split("/", specifier.startsWith("@") ? 2 : 1).join("/");

/**
 * Counts, for each of our files, who imports it and what it imports.
 * Instability is the number from the book Clean Architecture: dependencies / (dependents + dependencies).
 */
export function measureImports(
  modules: readonly CruisedModule[],
): readonly ImportNumbers[] {
  return modules
    .filter((module) => ours(module.source))
    .map((module) => {
      const own = module.dependencies.filter((dependency) =>
        ours(dependency.resolved),
      );
      const thirdParty = module.dependencies.filter((dependency) =>
        dependency.dependencyTypes.some((type) => type.startsWith("npm")),
      );
      const total = module.dependents.length + own.length;
      return {
        path: module.source,
        import_dependents: module.dependents.length,
        import_dependencies: own.length,
        import_instability:
          total === 0 ? 0 : Math.round((100 * own.length) / total),
        third_party_imports: new Set(
          thirdParty.map((dependency) => library(dependency.module)),
        ).size,
        type_only_imports: own.filter((dependency) =>
          dependency.dependencyTypes.includes("type-only"),
        ).length,
      };
    });
}
