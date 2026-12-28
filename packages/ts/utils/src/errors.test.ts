import { expect, it } from "vitest";
import { AppError, errorKind } from "./errors.ts";

it("carries its kind, its message and its cause", () => {
  const cause = new Error("socket closed");
  const error = new AppError("upstream", "GitHub did not answer", { cause });
  expect(error).toBeInstanceOf(Error);
  expect(error).toMatchObject({
    name: "AppError",
    kind: "upstream",
    message: "GitHub did not answer",
    cause,
  });
});

it("reads a kind only from an AppError", () => {
  expect(errorKind(new AppError("forbidden", "no"))).toBe("forbidden");
  expect(errorKind(new Error("no"))).toBeUndefined();
  expect(errorKind({ kind: "forbidden" })).toBeUndefined();
});
