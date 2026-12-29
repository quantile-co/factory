import { expect, it } from "vitest";
import { columns } from "./describe-columns.ts";
import { fileNameOf, listScenarios } from "./list-scenarios.ts";

const codeChartaColumns = new Set(["rloc", "complexity"]);

it("uses only columns the map has", () => {
  const used = listScenarios().flatMap(({ settings }) => [
    settings.areaMetric,
    settings.heightMetric,
    settings.colorMetric,
  ]);
  const unknown = used.filter(
    (metric) => !(metric in columns) && !codeChartaColumns.has(metric),
  );
  expect(unknown).toEqual([]);
});

it("leaves tests, fakes and tooling out of the product views, and nothing out of the last one", () => {
  const [product] = listScenarios();
  const paths = product?.settings.excludedNodes.map((node) => node.path);
  expect(paths).toEqual(
    expect.arrayContaining([
      "*.test.ts",
      "**/tests/**",
      "**/fakes/**",
      "**/ts/build/**",
      "**/py/check/**",
      "**/scripts/**",
      "*.json",
    ]),
  );
  expect(listScenarios().at(-1)?.settings.excludedNodes).toEqual([]);
});

it("gives every scenario its own file name", () => {
  const names = listScenarios().map(fileNameOf);
  expect(new Set(names).size).toBe(names.length);
  expect(names[0]).toBe("factory-product-code.ccscenario");
});

it("writes the views it wrote when they were last approved", async () => {
  // The whole of each view: its name and description, what it shows, and every path it leaves out.
  await expect(
    `${JSON.stringify(listScenarios(), null, 2)}\n`,
  ).toMatchFileSnapshot("./__snapshots__/scenarios.json");
});
