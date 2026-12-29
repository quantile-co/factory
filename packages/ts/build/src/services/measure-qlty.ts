/** What Qlty says about one file. CodeCharta has none of these numbers itself. */
export interface QltyNumbers {
  readonly path: string;
  readonly qlty_classes: number;
  readonly qlty_functions: number;
  readonly qlty_fields: number;
  readonly qlty_cyclomatic_complexity: number;
  /** How hard the file is to follow: nesting and breaks in the flow count for more. */
  readonly qlty_cognitive_complexity: number;
  /** Cohesion of the classes in the file (LCOM4). 1 for a class whose methods belong together; 0 without a class. */
  readonly qlty_lcom: number;
  /** Findings of every kind. The columns below say how many of each kind. */
  readonly qlty_smells: number;
  readonly qlty_boolean_logic: number;
  readonly qlty_nested_control_flow: number;
  readonly qlty_function_parameters: number;
  readonly qlty_return_statements: number;
  readonly qlty_file_complexity: number;
  readonly qlty_function_complexity: number;
  /** Identical and similar code are counted where the finding starts. */
  readonly qlty_identical_code: number;
  readonly qlty_similar_code: number;
}

/** The part of `qlty metrics --json` this needs. */
export interface QltyStats {
  readonly path: string;
  readonly kind: string;
  readonly classes?: number;
  readonly functions?: number;
  readonly fields?: number;
  readonly cyclomatic?: number;
  readonly complexity?: number;
  readonly lcom4?: number;
}

/** The part of `qlty smells --sarif` this needs. */
export interface QltySmell {
  readonly ruleId: string;
  readonly locations: readonly {
    readonly physicalLocation: {
      readonly artifactLocation: { readonly uri: string };
    };
  }[];
}

/** One row for each file Qlty measured, with its smells counted in. */
export function measureQlty(
  stats: readonly QltyStats[],
  smells: readonly QltySmell[],
): readonly QltyNumbers[] {
  const byFile = Map.groupBy(
    smells,
    (smell) => smell.locations[0]?.physicalLocation.artifactLocation.uri ?? "",
  );
  const count = (path: string, kind: string) =>
    byFile.get(path)?.filter((smell) => smell.ruleId === `qlty:${kind}`)
      .length ?? 0;

  return stats
    .filter((each) => each.kind === "COMPONENT_TYPE_FILE")
    .map((file) => ({
      path: file.path,
      qlty_classes: file.classes ?? 0,
      qlty_functions: file.functions ?? 0,
      qlty_fields: file.fields ?? 0,
      qlty_cyclomatic_complexity: file.cyclomatic ?? 0,
      qlty_cognitive_complexity: file.complexity ?? 0,
      qlty_lcom: file.lcom4 ?? 0,
      qlty_smells: byFile.get(file.path)?.length ?? 0,
      qlty_boolean_logic: count(file.path, "boolean-logic"),
      qlty_nested_control_flow: count(file.path, "nested-control-flow"),
      qlty_function_parameters: count(file.path, "function-parameters"),
      qlty_return_statements: count(file.path, "return-statements"),
      qlty_file_complexity: count(file.path, "file-complexity"),
      qlty_function_complexity: count(file.path, "function-complexity"),
      qlty_identical_code: count(file.path, "identical-code"),
      qlty_similar_code: count(file.path, "similar-code"),
    }));
}
