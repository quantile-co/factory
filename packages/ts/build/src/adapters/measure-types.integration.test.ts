import { expect, it } from "vitest";
import { program, root } from "../test/example-program.ts";
import { measureTypes } from "./measure-types.ts";

function measure(name: string) {
  const all = program();
  const file = all.getSourceFile(`${root}/${name}`);
  if (!file) throw new Error(`No file ${name}`);
  return measureTypes(all, file, name);
}

it("finds nothing in a service that takes and returns plain models", () => {
  expect(measure("services/good.ts")).toMatchObject({
    outer_types_returned: 0,
    outer_types_accepted: 0,
  });
});

it("counts a service that returns a row and takes an adapter", () => {
  expect(measure("services/bad.ts")).toMatchObject({
    outer_types_returned: 1,
    outer_types_accepted: 1,
  });
});

it("counts a call of an adapter that is written out, and not one passed to a service", () => {
  expect(measure("routes/orders-route.ts").adapter_methods_called).toBe(1);
});

it("counts a route that answers with an inner type, and not one that answers with its own shape", () => {
  expect(measure("routes/orders-route.ts").inner_types_answered).toBe(1);
});
