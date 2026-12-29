import { expect, it } from "vitest";
import { findUnusedSnapshots } from "./find-unused-snapshots.ts";

const email = "packages/ts/api-keys/src/components/emails";

it("finds nothing when a test next to the folder names every file in it", () => {
  const files = [
    {
      path: `${email}/key-created-email.test.tsx`,
      text: 'toMatchFileSnapshot("./__snapshots__/key-created-email.html")',
    },
    { path: `${email}/__snapshots__/key-created-email.html` },
    {
      path: "packages/py/x/tests/unit/services/test_list.py",
      text: 'external_file("__snapshots__/list.txt")',
    },
    { path: "packages/py/x/tests/unit/services/__snapshots__/list.txt" },
  ];

  expect(findUnusedSnapshots(files)).toEqual([]);
});

it("finds the file a deleted or renamed test left behind", () => {
  const files = [
    {
      path: `${email}/key-created-email.test.tsx`,
      text: 'toMatchFileSnapshot("./__snapshots__/key-created-email.html")',
    },
    { path: `${email}/__snapshots__/key-created-email.html` },
    { path: `${email}/__snapshots__/welcome-email.html` },
  ];

  expect(findUnusedSnapshots(files)).toEqual([
    `${email}/__snapshots__/welcome-email.html`,
  ]);
});

it("does not count a test in another folder, or a file that is not a test", () => {
  const files = [
    {
      path: "packages/ts/traces/src/jobs/other.test.ts",
      text: '"./__snapshots__/key-created-email.html"',
    },
    {
      path: `${email}/key-created-email.tsx`,
      text: '"./__snapshots__/key-created-email.html"',
    },
    { path: `${email}/__snapshots__/key-created-email.html` },
  ];

  expect(findUnusedSnapshots(files)).toEqual([
    `${email}/__snapshots__/key-created-email.html`,
  ]);
});

it("takes a file for a test only when its name ends the way a test's does", () => {
  const folder = "packages/ts/x/src/services";
  const names = (test: string) =>
    findUnusedSnapshots([
      { path: test, text: '"__snapshots__/a.json"' },
      { path: `${folder}/__snapshots__/a.json` },
    ]);
  const isTest = (name: string) => names(`${folder}/${name}`).length === 0;

  expect([
    isTest("a.test.ts"),
    isTest("a.test.tsx"),
    isTest("test_a.py"),
  ]).toEqual([true, true, true]);
  expect([
    isTest("a.test.ts.bak"),
    isTest("a.test.tsxx"),
    isTest("latest_a.py"),
    isTest("test_a.pyc"),
  ]).toEqual([false, false, false, false]);
});

it("does not count a test whose text was not read", () => {
  const folder = "packages/ts/x/src/services";

  expect(
    findUnusedSnapshots([
      { path: `${folder}/a.test.ts` },
      { path: `${folder}/__snapshots__/a.json` },
    ]),
  ).toEqual([`${folder}/__snapshots__/a.json`]);
});
