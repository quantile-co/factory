import { expect, it } from "vitest";
import { measureQlty } from "./measure-qlty.ts";

const at = (uri: string) => [
  { physicalLocation: { artifactLocation: { uri } } },
];
const stats = [
  { path: "src", kind: "COMPONENT_TYPE_DIRECTORY", functions: 9 },
  {
    path: "src/a.ts",
    kind: "COMPONENT_TYPE_FILE",
    classes: 1,
    functions: 4,
    fields: 2,
    cyclomatic: 7,
    complexity: 5,
    lcom4: 2,
  },
  { path: "src/b.ts", kind: "COMPONENT_TYPE_FILE" },
];
const smells = [
  { ruleId: "qlty:function-complexity", locations: at("src/a.ts") },
  { ruleId: "qlty:similar-code", locations: at("src/a.ts") },
  { ruleId: "qlty:identical-code", locations: at("src/a.ts") },
];

it("gives one row for each file, not for folders", () => {
  expect(measureQlty(stats, smells).map((row) => row.path)).toEqual([
    "src/a.ts",
    "src/b.ts",
  ]);
});

it("takes the numbers of a file and counts its smells", () => {
  expect(measureQlty(stats, smells)[0]).toEqual({
    path: "src/a.ts",
    qlty_classes: 1,
    qlty_functions: 4,
    qlty_fields: 2,
    qlty_cyclomatic_complexity: 7,
    qlty_cognitive_complexity: 5,
    qlty_lcom: 2,
    qlty_smells: 3,
    qlty_boolean_logic: 0,
    qlty_nested_control_flow: 0,
    qlty_function_parameters: 0,
    qlty_return_statements: 0,
    qlty_file_complexity: 0,
    qlty_function_complexity: 1,
    qlty_identical_code: 1,
    qlty_similar_code: 1,
  });
});

it("gives zeros for a file Qlty has nothing to say about", () => {
  expect(measureQlty(stats, smells)[1]).toMatchObject({
    qlty_functions: 0,
    qlty_lcom: 0,
    qlty_smells: 0,
  });
});
