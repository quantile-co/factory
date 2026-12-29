/** A saved view for CodeCharta's viewer: a `.ccscenario` file, as the viewer imports it. */
export interface Scenario {
  readonly schemaVersion: 3;
  readonly name: string;
  readonly description: string;
  readonly settings: {
    readonly areaMetric: string;
    readonly heightMetric: string;
    readonly colorMetric: string;
    readonly isColorMetricLinkedToHeightMetric: boolean;
    /** Paths the view leaves out, in .gitignore syntax. The files stay in the map. */
    readonly excludedNodes: readonly { readonly path: string }[];
  };
}

// Left out of a view while looking, never out of the map: tests, fakes and the tooling are measured too.
const tests = [
  "*.test.ts",
  "*.test.tsx",
  "*.bombadil.ts",
  "*.playwright.ts",
  "**/tests/**",
  "**/__snapshots__/**",
];
const fakes = ["**/fakes/**"];
// Settings files are not code. They stay in the map, because the dependency view needs each package.json
// to show a package at its level; a view leaves them out.
const settings = [
  "*.json",
  "*.yaml",
  "*.toml",
  "*.cjs",
  "*.config.ts",
  ".dependency-cruiser.ts",
];
// Run by us, not shipped: the build, check and test domains in both languages, and scripts (generators, seed data, set-up).
const ourOwnTools = ["ts", "py"].flatMap((language) =>
  ["build", "check", "test"].map((domain) => `**/${language}/${domain}/**`),
);
const tooling = [
  ...ourOwnTools,
  "**/scripts/**",
  "**/_scripts/**",
  ...settings,
];

function view(
  name: string,
  description: string,
  height: string,
  color: string,
  leftOut: readonly string[],
): Scenario {
  return {
    schemaVersion: 3,
    name,
    description,
    settings: {
      areaMetric: "rloc",
      heightMetric: height,
      colorMetric: color,
      isColorMetricLinkedToHeightMetric: height === color,
      excludedNodes: leftOut.map((path) => ({ path })),
    },
  };
}

/** The views we keep coming back to. Import them once in the viewer: Scenarios, then Import scenarios. */
export function listScenarios(): readonly Scenario[] {
  const product = [...tests, ...fakes, ...tooling];
  return [
    view(
      "factory: product code",
      "Complexity of the code we ship, without tests, fakes, scripts and tooling.",
      "complexity",
      "complexity",
      product,
    ),
    view(
      "factory: stable dependencies",
      "Height: how many files depend on a file. Color: its instability. Tall buildings should be green.",
      "import_dependents",
      "import_instability",
      product,
    ),
    view(
      "factory: hard to follow",
      "Height: cognitive complexity. Color: smells. Product code only.",
      "qlty_cognitive_complexity",
      "qlty_smells",
      product,
    ),
    view(
      "factory: the edge",
      "Height: adapters built. Color: asking for the time or for chance. Both belong at the edge, not in services.",
      "adapters_built",
      "clock_and_random_calls",
      product,
    ),
    view(
      "factory: tests and fakes too",
      "Complexity of everything except the tooling and the settings files.",
      "complexity",
      "complexity",
      tooling,
    ),
    view(
      "factory: everything",
      "Complexity of every file in the map.",
      "complexity",
      "complexity",
      [],
    ),
  ];
}

/** The file name of a scenario: its name in lower case with dashes. */
export function fileNameOf(scenario: Scenario): string {
  return `${scenario.name.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-")}.ccscenario`;
}
