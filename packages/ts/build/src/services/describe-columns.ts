// Stryker disable all: this file is a table of titles and descriptions for people. No test checks wording, and none should.
/** What CodeCharta should know about a column we add to its map. */
interface Column {
  readonly title: string;
  readonly description: string;
  /** A share or a score of one file. CodeCharta then shows the middle value for a folder, and does not add the files up. */
  readonly relative?: true;
  /** -1 when a lower number is better, 1 when a higher one is. Left out when neither is. */
  readonly direction?: -1 | 1;
}

/** The four numbers that are measured once for each kind of test. */
function testColumns(
  kind: string,
  test: string,
  task: string,
): Record<string, Column> {
  const tests = `${kind.replace("e2e_", "")} tests`;
  return {
    [`${kind}_line_coverage`]: {
      title: `Lines run by ${tests}`,
      description: `The share of the file's lines that ${test} runs. From ${task}:coverage.`,
      relative: true,
      direction: 1,
    },
    [`${kind}_branch_coverage`]: {
      title: `Branches run by ${tests}`,
      description: `The share of the file's branches (each side of an if) that ${test} runs. From ${task}:coverage.`,
      relative: true,
      direction: 1,
    },
    [`${kind}_mutation_score`]: {
      title: `Mutation score, ${tests}`,
      description: `The share of small changes to the file that ${test} notices. From ${task}:mutation.`,
      relative: true,
      direction: 1,
    },
    [`${kind}_mutants_survived`]: {
      title: `Changes no ${kind} test noticed`,
      description: `How many small changes to the file passed every ${kind} test, or had no test at all. From ${task}:mutation.`,
      direction: -1,
    },
  };
}

/** Every column the build domain adds to the CodeCharta map. */
export const columns: Record<string, Column> = {
  ...testColumns("unit", "a unit test", "pnpm test:unit"),
  ...testColumns("integration", "an integration test", "pnpm test:integration"),
  ...testColumns("system", "a system test", "pnpm test:system"),
  ...testColumns(
    "e2e_playwright",
    "a Playwright test",
    "pnpm test:e2e:playwright",
  ),
  ...testColumns(
    "e2e_schemathesis",
    "a request Schemathesis made up",
    "pnpm test:e2e:schemathesis",
  ),
  ...testColumns("all", "a test of any kind", "pnpm test:all"),
  test_seconds: {
    title: "Seconds the tests in the file take",
    description:
      "Only on a test file: how long it took the last time its task ran. From pnpm test and pnpm test:e2e:playwright.",
    direction: -1,
  },
  import_dependents: {
    title: "Files that import this file",
    description: "How many of our files depend on this one.",
  },
  import_dependencies: {
    title: "Files this file imports",
    description: "How many of our files this one depends on.",
  },
  import_instability: {
    title: "Instability",
    description:
      "What the file depends on, divided by that plus what depends on it. 0 is stable, 100 is unstable.",
    relative: true,
  },
  third_party_imports: {
    title: "Libraries imported",
    description: "How many third-party libraries the file imports.",
    direction: -1,
  },
  type_only_imports: {
    title: "Type-only imports",
    description:
      "Imports of our files that bring in only a type. TypeScript only.",
  },
  python_type_precision: {
    title: "Type precision (Python)",
    description:
      "The share of expressions with a real type, not Any. From mypy.",
    relative: true,
    direction: 1,
  },
  qlty_classes: {
    title: "Classes and interfaces (Qlty)",
    description: "Classes and interfaces declared in the file.",
  },
  qlty_functions: {
    title: "Functions (Qlty)",
    description: "Functions and methods in the file.",
  },
  qlty_fields: {
    title: "Fields (Qlty)",
    description: "Fields of the classes in the file.",
  },
  qlty_cyclomatic_complexity: {
    title: "Cyclomatic complexity (Qlty)",
    description: "Paths through the code of the file.",
    direction: -1,
  },
  qlty_cognitive_complexity: {
    title: "Cognitive complexity (Qlty)",
    description:
      "How hard the file is to follow: nesting and breaks in the flow count for more.",
    direction: -1,
  },
  qlty_lcom: {
    title: "Cohesion of classes (Qlty LCOM)",
    description:
      "Groups of methods in a class that share nothing. 1 is a class that belongs together; 0 means no class.",
    relative: true,
    direction: -1,
  },
  qlty_smells: {
    title: "Smells (Qlty)",
    description: "Findings of every kind.",
    direction: -1,
  },
  qlty_boolean_logic: {
    title: "Smell: boolean logic",
    description: "Conditions with many and/or parts.",
    direction: -1,
  },
  qlty_nested_control_flow: {
    title: "Smell: deep nesting",
    description: "Control flow nested too deep.",
    direction: -1,
  },
  qlty_function_parameters: {
    title: "Smell: many parameters",
    description: "Functions with too many parameters.",
    direction: -1,
  },
  qlty_return_statements: {
    title: "Smell: many returns",
    description: "Functions with too many return statements.",
    direction: -1,
  },
  qlty_file_complexity: {
    title: "Smell: complex file",
    description: "The file as a whole is too complex.",
    direction: -1,
  },
  qlty_function_complexity: {
    title: "Smell: complex function",
    description: "Functions that are too complex.",
    direction: -1,
  },
  qlty_identical_code: {
    title: "Smell: identical code",
    description:
      "Code that is repeated word for word, counted where it starts.",
    direction: -1,
  },
  qlty_similar_code: {
    title: "Smell: similar code",
    description:
      "Code that is repeated with small changes, counted where it starts.",
    direction: -1,
  },
  abstract_types: {
    title: "Interfaces",
    description:
      "Interfaces and abstract classes declared here. Expected in services and types.",
  },
  concrete_types: {
    title: "Classes",
    description: "Classes that can be created. Expected in adapters.",
  },
  exported_names: {
    title: "Shared names",
    description: "Names the file shares with other files.",
  },
  environment_reads: {
    title: "Environment reads",
    description:
      "Reads of process.env or os.environ. Expected in the config domain.",
    direction: -1,
  },
  clock_and_random_calls: {
    title: "Clock and chance",
    description:
      "Asking for the time or for chance. In a service, only as the default of an argument a test can replace.",
    direction: -1,
  },
  adapters_built: {
    title: "Adapters built",
    description: "Adapters created here. Expected in entry points.",
  },
  magic_numbers: {
    title: "Numbers without a name",
    description: "Numbers written into the code, other than 0, 1, -1 and 2.",
    direction: -1,
  },
  outer_types_returned: {
    title: "Outer types returned",
    description:
      "Exported functions that return a type from an adapter, the database or a library. Means something in services only.",
    direction: -1,
  },
  outer_types_accepted: {
    title: "Outer types accepted",
    description:
      "Arguments of exported functions with a type from an adapter, the database or a library. Means something in services only.",
    direction: -1,
  },
  adapter_methods_called: {
    title: "Adapter methods called",
    description: "Calls of a method on an adapter, written out here.",
    direction: -1,
  },
  inner_types_answered: {
    title: "Inner types answered",
    description:
      "A route that answers with an inner type and not its own schema.",
    direction: -1,
  },
  implementations: {
    title: "Implementations",
    description:
      "Classes that implement an interface declared here. A port usually has two: the real one and the fake. TypeScript only.",
    direction: 1,
  },
  tables_used: {
    title: "Tables used",
    description: "Database tables this file names. TypeScript only.",
    direction: -1,
  },
  table_references: {
    title: "Table references",
    description:
      "Places in this file that name a database table. The domain with the most for a table is likely its owner. TypeScript only.",
    direction: -1,
  },
  interface_methods: {
    title: "Methods of the largest interface",
    description: "A small interface is named by one role.",
    direction: -1,
  },
  pass_through_functions: {
    title: "Pass-through functions",
    description:
      "Named functions whose whole body is one call that hands on exactly their own arguments.",
    direction: -1,
  },
  calls_received: {
    title: "Calls received",
    description:
      "Places in other files that call a function or method declared here, or draw a component from it. Tests are not counted. TypeScript only.",
    direction: 1,
  },
};

/**
 * Columns of CodeCharta itself that are a ratio or a figure about one function. It adds them up for
 * a folder, which says nothing; as shares, a folder shows the middle value.
 */
const sharesOfCodeCharta = [
  "comment_ratio",
  ...["max", "min", "mean", "median"].flatMap((kind) =>
    ["complexity", "parameters", "rloc"].map(
      (what) => `${kind}_${what}_per_function`,
    ),
  ),
];

/** The part of a CodeCharta map this changes. */
export interface CodeChartaMap {
  lenses: {
    metrics: {
      attributeTypes: Record<string, string>;
      attributeDescriptors: Record<string, object>;
    };
  };
}

/** Tells the map what each of our columns means, and which columns must not be added up for a folder. */
export function describeColumns<Map extends CodeChartaMap>(map: Map): Map {
  const { attributeTypes, attributeDescriptors } = map.lenses.metrics;
  for (const [name, column] of Object.entries(columns)) {
    attributeTypes[name] = column.relative ? "relative" : "absolute";
    attributeDescriptors[name] = {
      title: column.title,
      description: column.description,
      hintLowValue: "",
      hintHighValue: "",
      link: "",
      direction: column.direction ?? -1,
      analyzers: ["factory build"],
    };
  }
  for (const name of sharesOfCodeCharta) attributeTypes[name] = "relative";
  return map;
}
