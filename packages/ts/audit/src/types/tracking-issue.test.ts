import { expect, it } from "vitest";
import type { Finding } from "./finding.ts";
import {
  isTrackingIssue,
  marker,
  trackingBody,
  trackingState,
} from "./tracking-issue.ts";

const dashboard = "https://github.com/owner/repo/security";
const finding: Finding = {
  number: 9,
  severity: "warning",
  path: "src/index.ts",
  line: 4,
};

it("lists each finding with its severity and place under the count", () => {
  expect(
    trackingBody(
      [finding, { number: 12, severity: "error", path: "a.ts" }],
      dashboard,
    ),
  ).toBe(
    [
      marker,
      "",
      `Open Standard findings: **2**. [View in Security and quality](${dashboard}).`,
      "",
      "- Finding 9 — **warning** — <code>src/index.ts:4</code>",
      "- Finding 12 — **error** — <code>a.ts:?</code>",
    ].join("\n"),
  );
});

it("ends at the count when there are no findings", () => {
  expect(trackingBody([], dashboard)).toBe(
    `${marker}\n\nOpen Standard findings: **0**. [View in Security and quality](${dashboard}).`,
  );
});

it("keeps a path from being read as HTML, a mention or a second line", () => {
  expect(
    trackingBody(
      [{ ...finding, path: "a&b/<img>/@owner\r\n- Finding 1" }],
      dashboard,
    ),
  ).toContain("<code>a&amp;b/&lt;img&gt;/&#64;owner  - Finding 1:4</code>");
});

it("lists the first 50 findings and says there are more", () => {
  const findings = Array.from({ length: 51 }, (_unused, index) => ({
    ...finding,
    number: index + 1,
  }));
  const body = trackingBody(findings, dashboard);
  expect(body).toContain("Open Standard findings: **51**.");
  expect(body).toContain("- Finding 50 —");
  expect(body).not.toContain("- Finding 51 —");
  expect(
    body.endsWith(
      "\n\nShowing the first 50. See Standard findings for the full list.",
    ),
  ).toBe(true);
  expect(trackingBody(findings.slice(0, 50), dashboard)).not.toContain(
    "Showing the first",
  );
});

it("knows the tracking issue by the marker its body starts with", () => {
  expect(isTrackingIssue(trackingBody([finding], dashboard))).toBe(true);
  expect(isTrackingIssue(`Quoting ${marker}`)).toBe(false);
  expect(isTrackingIssue(null)).toBe(false);
});

it("is open while there are findings and closed once there are none", () => {
  expect(trackingState([finding])).toBe("open");
  expect(trackingState([])).toBe("closed");
});
