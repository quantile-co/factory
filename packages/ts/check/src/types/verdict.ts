/** Check squared's answer on a change: allowed, or why a person must review. */
export interface Verdict {
  readonly conclusion: "success" | "action_required";
  readonly title: string;
  readonly summary: string;
}
