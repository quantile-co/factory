import { expect, it } from "vitest";
import { files, program, root } from "../test/example-program.ts";
import { measureTableUses, measureUses } from "./measure-uses.ts";

function uses(name: string) {
  const all = program();
  const ours = all.getSourceFiles().filter((file) => file.fileName in files);
  const numbers = measureUses(
    all,
    new Map(ours.map((file) => [file.fileName.slice(root.length + 1), file])),
  );
  return numbers.find((each) => each.path === name);
}

it("counts the classes that implement an interface of a file, and the calls from other files", () => {
  // SqlOrders implements Orders. getOrder is called by the route, and Orders.find by the other service.
  expect(uses("services/good.ts")).toMatchObject({
    implementations: 1,
    calls_received: 2,
  });
});

it("does not count a call inside the same file", () => {
  expect(uses("routes/orders-route.ts")).toMatchObject({
    implementations: 0,
    calls_received: 0,
  });
});

it("counts the tables a file names and how often, and not the columns", () => {
  expect(uses("adapters/table-orders.ts")).toMatchObject({
    tables_used: 2,
    table_references: 3,
  });
});

it("lists, for every table, the domains that name it", () => {
  const all = program();
  const ours = all.getSourceFiles().filter((file) => file.fileName in files);
  const uses = measureTableUses(
    all,
    new Map(ours.map((file) => [file.fileName.slice("/repo/".length), file])),
  );
  expect(uses).toEqual([
    { table: "lines", domain: "shop", references: 1 },
    { table: "orders", domain: "shop", references: 2 },
  ]);
});
