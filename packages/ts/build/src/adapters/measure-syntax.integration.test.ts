import { expect, it } from "vitest";
import { measureSyntax } from "./measure-syntax.ts";

// The adapter with the real thing behind it: the TypeScript compiler reads each piece of code.
const measure = (text: string) => measureSyntax("file.ts", text);

it("counts interfaces and abstract classes apart from classes that can be created", () => {
  const numbers = measure(
    "interface Port {}\nabstract class Base {}\nclass Real {}\nclass Other {}",
  );
  expect(numbers).toMatchObject({ abstract_types: 2, concrete_types: 2 });
});

it("counts every name a file shares", () => {
  const numbers = measure(
    "export const a = 1, b = 2\nexport function c() {}\nconst d = 3\nexport { d }\nconst hidden = 4",
  );
  expect(numbers.exported_names).toBe(4);
});

it("counts reads of the environment", () => {
  expect(
    measure("const url = process.env.URL ?? process.env['OTHER']")
      .environment_reads,
  ).toBe(2);
});

it("counts asking for the time or for chance, but not a date made from a value", () => {
  const numbers = measure(
    "Date.now(); new Date(); Math.random(); crypto.randomUUID(); new Date(2026, 0, 1)",
  );
  expect(numbers.clock_and_random_calls).toBe(4);
});

it("counts an adapter being built, and not a function from an adapters folder or another object", () => {
  const text = [
    'import { SqlOrders } from "../adapters/sql-orders.ts"',
    'import { startWorker } from "../adapters/start-worker.ts"',
    "const orders = new SqlOrders(url)",
    "startWorker(job)",
    "const other = new Map()",
  ].join("\n");
  expect(measure(text).adapters_built).toBe(1);
});

it("says nothing about a comment or a string", () => {
  const numbers = measure(
    '// process.env.X new Date()\nconst text = "Math.random()"',
  );
  expect(numbers).toMatchObject({
    environment_reads: 0,
    clock_and_random_calls: 0,
  });
});

it("counts a number without a name, and not a named one or a plain one", () => {
  const text =
    "const LIMIT = 50\nconst MINUS = -7\ntype Code = 404\nwait(3000); retry(0, 1, 2); const half = total / 2 + 17";
  expect(measure(text).magic_numbers).toBe(2);
});

it("gives the methods of the largest interface, however they are written", () => {
  const text =
    "interface Small { find(id: string): string }\ninterface Large { a(): void; b: () => void; c(): void; name: string }";
  expect(measure(text).interface_methods).toBe(3);
});

it("counts a named function that only passes its arguments on, and not one that adds something", () => {
  const text =
    "function passes(id: string, name: string) { return inner(name, id) }\n" +
    "const alsoPasses = async (id: string) => await store.find(id)\n" +
    "function adds(id: string) { return inner(id, true) }\n" +
    "function decides(id: string) { if (!id) throw new Error(); return inner(id) }\n" +
    "items.map((item) => inner(item))";
  expect(measure(text).pass_through_functions).toBe(2);
});
