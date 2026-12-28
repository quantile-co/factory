// The one issue that tracks a repository's open Code Quality findings. Its
// body starts with a marker, so Audit finds it again whatever its title.
import type { Finding } from "./finding.ts";

export const marker = "<!-- code-quality-tracker -->";
export const title = "Code Quality findings";

/** The most findings the issue lists; it counts the rest. */
const listed = 50;

export type IssueState = "open" | "closed";

export interface TrackingIssue {
  readonly number: number;
  readonly body: string;
  readonly state: IssueState;
}

/** Whether an issue with `body` is the tracking issue. */
export function isTrackingIssue(body: string | null | undefined): boolean {
  return body?.startsWith(marker) === true;
}

/** Open while there are findings, closed once there are none. */
export function trackingState(findings: readonly Finding[]): IssueState {
  return findings.length === 0 ? "closed" : "open";
}

// A path is repository content: keep it from being read as HTML, a mention
// or a second line.
function escaped(path: string): string {
  return path
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("@", "&#64;")
    .replaceAll(/[\r\n]/gu, " ");
}

/**
 * The issue's body for `findings`, in the order given, linking to
 * `dashboard`, the repository's Security and quality page.
 */
export function trackingBody(
  findings: readonly Finding[],
  dashboard: string,
): string {
  const lines = [
    marker,
    "",
    `Open Standard findings: **${findings.length}**. [View in Security and quality](${dashboard}).`,
    "",
    ...findings
      .slice(0, listed)
      .map(
        ({ number, severity, path, line }) =>
          `- Finding ${number} — **${severity}** — <code>${escaped(path)}:${line ?? "?"}</code>`,
      ),
  ];
  if (findings.length > listed)
    lines.push(
      "",
      `Showing the first ${listed}. See Standard findings for the full list.`,
    );
  return lines.join("\n").trimEnd();
}
