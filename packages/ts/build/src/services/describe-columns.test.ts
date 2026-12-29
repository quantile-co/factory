import { expect, it } from "vitest";
import {
  type CodeChartaMap,
  columns,
  describeColumns,
} from "./describe-columns.ts";

const empty = (): CodeChartaMap => ({
  lenses: {
    metrics: { attributeTypes: { rloc: "absolute" }, attributeDescriptors: {} },
  },
});

it("marks a share as relative, so a folder does not add its files up", () => {
  const { attributeTypes } = describeColumns(empty()).lenses.metrics;
  expect(attributeTypes).toMatchObject({
    import_instability: "relative",
    python_type_precision: "relative",
    qlty_lcom: "relative",
  });
});

it("marks a count as absolute and leaves the columns of CodeCharta alone", () => {
  const { attributeTypes } = describeColumns(empty()).lenses.metrics;
  expect(attributeTypes).toMatchObject({
    adapters_built: "absolute",
    magic_numbers: "absolute",
    rloc: "absolute",
  });
});

it("marks the ratios and per-function figures of CodeCharta as relative too", () => {
  const { attributeTypes } = describeColumns(empty()).lenses.metrics;
  expect(attributeTypes).toMatchObject({
    comment_ratio: "relative",
    max_complexity_per_function: "relative",
  });
});

it("gives every column a title and a description", () => {
  const { attributeDescriptors } = describeColumns(empty()).lenses.metrics;
  expect(Object.keys(attributeDescriptors)).toEqual(Object.keys(columns));
  expect(attributeDescriptors.adapters_built).toMatchObject({
    title: "Adapters built",
  });
});
