import { expect, it } from "vitest";
import { FakeQualityTracker } from "../adapters/fakes/fake-quality-tracker.ts";
import type { Finding } from "../types/finding.ts";
import { sync } from "./sync.ts";

const dashboard = "https://github.com/owner/repo/security";
const finding: Finding = {
  number: 9,
  severity: "warning",
  path: "src/index.ts",
  line: 4,
};

it("keeps one issue in line through new, changed, cleared and returning findings", async () => {
  const tracker = new FakeQualityTracker();
  tracker.open = [finding];
  expect(await sync({ tracker }, dashboard)).toBe("created");
  expect(tracker.tracked?.body).toContain("src/index.ts:4");
  expect(await sync({ tracker }, dashboard)).toBe("unchanged");
  tracker.open = [{ ...finding, number: 10 }];
  expect(await sync({ tracker }, dashboard)).toBe("updated");
  tracker.open = [];
  expect(await sync({ tracker }, dashboard)).toBe("closed");
  expect(tracker.tracked?.body).toContain("Open Standard findings: **0**");
  expect(await sync({ tracker }, dashboard)).toBe("unchanged");
  tracker.open = [finding];
  expect(await sync({ tracker }, dashboard)).toBe("reopened");
  expect(tracker.writes).toEqual([
    "create Code Quality findings",
    "update 42 open",
    "update 42 closed",
    "update 42 open",
  ]);
});

it("opens no issue while there has never been a finding", async () => {
  const tracker = new FakeQualityTracker();
  expect(await sync({ tracker }, dashboard)).toBe("unchanged");
  expect(tracker.writes).toEqual([]);
});

it("lists the findings by number, whatever order they arrive in", async () => {
  const tracker = new FakeQualityTracker();
  tracker.open = [
    { ...finding, number: 30 },
    { ...finding, number: 4 },
  ];
  await sync({ tracker }, dashboard);
  const body = tracker.tracked?.body ?? "";
  expect(body.indexOf("Finding 4 ")).toBeGreaterThan(0);
  expect(body.indexOf("Finding 4 ")).toBeLessThan(body.indexOf("Finding 30 "));
});

it("touches no issue when the findings can't be read", async () => {
  const tracker = new FakeQualityTracker();
  tracker.tracked = { number: 42, body: "stale", state: "open" };
  tracker.failing = true;
  await expect(sync({ tracker }, dashboard)).rejects.toThrow("findings failed");
  expect(tracker.writes).toEqual([]);
});
