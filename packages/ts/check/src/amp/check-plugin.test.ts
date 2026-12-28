import type { ToolResultEvent } from "@ampcode/plugin";
import { expect, it } from "vitest";
import { type CheckPluginHost, checkPlugin } from "./check-plugin.ts";

const workspace = "/work/repo";
const config = '{ "check-squared": { "protectedPaths": [".github/**"] } }';

/** Amp, where every tool call modified the files its input lists. */
function host(root: string | null = workspace): CheckPluginHost {
  return {
    system: {
      workspaceRoot:
        root === null ? null : { toString: () => `file://${root}` },
    },
    helpers: {
      filePathFromURI: (uri) => uri.toString().replace("file://", ""),
      filesModifiedByToolCall: ({ input }) =>
        Array.isArray(input.files)
          ? input.files.map((file) => ({
              toString: () => `file://${String(file)}`,
            }))
          : null,
    },
  };
}

const edited = (
  files: readonly string[],
  overrides: Partial<ToolResultEvent> = {},
): ToolResultEvent => ({
  toolUseID: "toolu_1",
  tool: "edit_file",
  input: { files },
  status: "done",
  output: "Edited",
  thread: { id: "T-1" },
  ...overrides,
});

const reads =
  (text: string | undefined) =>
  (path: string): string | undefined =>
    path === `${workspace}/factory.json` ? text : undefined;

it("adds the warning to a string, an object or a missing result", () => {
  const warn = checkPlugin(host(), reads(config));
  const file = `${workspace}/.github/workflows/check.yaml`;
  const text = warn(edited([file]));
  expect(text).toMatchObject({ status: "done" });
  expect(text?.output).toMatch(
    /^Edited\n\nCheck squared: you changed `\.github\/workflows\/check\.yaml`\./u,
  );
  expect(warn(edited([file], { output: { diff: "+1" } }))).toMatchObject({
    status: "done",
    output: {
      diff: "+1",
      warning: expect.stringContaining("`.github/workflows/check.yaml`"),
    },
  });
  expect(warn(edited([file], { output: undefined }))?.output).toMatch(
    /^Check squared: you changed/u,
  );
});

it("names only the protected files an edit changed", () => {
  const warn = checkPlugin(host(), reads(config));
  const result = warn(
    edited([
      `${workspace}/README.md`,
      `${workspace}/.github/CODEOWNERS`,
      `${workspace}/factory.json`,
    ]),
  );
  expect(result?.output).toContain(
    "you changed `.github/CODEOWNERS`, `factory.json`.",
  );
});

it("leaves the result alone when nothing protected changed", () => {
  const warn = checkPlugin(host(), reads(config));
  for (const event of [
    edited([`${workspace}/README.md`]),
    // A test under a protected path needs no owner.
    edited([`${workspace}/.github/scripts/build.test.ts`]),
    // Outside the workspace.
    edited(["/work/other/.github/workflows/check.yaml"]),
    edited([`${workspace}/.github/CODEOWNERS`], { status: "error" }),
    edited([`${workspace}/.github/CODEOWNERS`], { status: "cancelled" }),
    edited([], { input: {} }),
  ])
    expect(warn(event)).toBeUndefined();
});

it("always warns about factory.json, even when it is missing or invalid", () => {
  for (const text of [undefined, "not json", '{ "unknown": 1 }']) {
    const warn = checkPlugin(host(), reads(text));
    expect(warn(edited([`${workspace}/factory.json`]))?.output).toContain(
      "`factory.json`",
    );
    expect(warn(edited([`${workspace}/.github/CODEOWNERS`]))).toBeUndefined();
  }
});

it("reads the config on every edit, so a change applies at once", () => {
  // The file appears between the first edit and the second.
  const texts = [undefined, config];
  const warn = checkPlugin(host(), (path) => reads(texts.shift())(path));
  const event = edited([`${workspace}/.github/CODEOWNERS`]);
  expect(warn(event)).toBeUndefined();
  expect(warn(event)?.output).toContain("`.github/CODEOWNERS`");
});

it("does nothing without a workspace", () => {
  const warn = checkPlugin(host(null), reads(config));
  expect(warn(edited([`${workspace}/factory.json`]))).toBeUndefined();
});
