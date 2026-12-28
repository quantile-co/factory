import { afterEach, expect, it, vi } from "vitest";
import { CommandFailure } from "../types/command-failure.ts";
import { runEntryPoint } from "./exit-code.ts";

afterEach(() => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
});

it("leaves the exit code alone when main succeeds", async () => {
  await runEntryPoint(async () => undefined);
  expect(process.exitCode).toBeUndefined();
});

it("exits with a failed command's own code and prints only its message", async () => {
  const printed = vi
    .spyOn(console, "error")
    .mockImplementation(() => undefined);
  await runEntryPoint(async () => {
    throw new CommandFailure(17, "pnpm failed");
  });
  expect(process.exitCode).toBe(17);
  expect(printed.mock.calls).toEqual([["pnpm failed"]]);
});

it("exits with 1 for any other failure", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  await runEntryPoint(async () => {
    throw new Error("Missing GITHUB_SHA");
  });
  expect(process.exitCode).toBe(1);
});

it("cancels main on SIGTERM and exits with 130, whatever main then throws", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  await runEntryPoint(async (signal) => {
    process.emit("SIGTERM");
    expect(signal.aborted).toBe(true);
    throw new CommandFailure(143, "Command cancelled");
  });
  expect(process.exitCode).toBe(130);
});
