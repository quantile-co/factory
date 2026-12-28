// One open GitHub Code Quality finding: its number, how severe its rule is
// and where it is.

const severities = ["error", "warning", "note", "none"] as const;
export type Severity = (typeof severities)[number];

export function isSeverity(value: unknown): value is Severity {
  return severities.some((severity) => severity === value);
}

export interface Finding {
  readonly number: number;
  readonly severity: Severity;
  readonly path: string;
  /** The line the finding starts at, when GitHub reports one. */
  readonly line?: number;
}

/** `findings` in the order of their numbers. */
export function byNumber(findings: readonly Finding[]): Finding[] {
  return [...findings].sort((a, b) => a.number - b.number);
}
