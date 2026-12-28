// The names the quantile-factory GitHub App posts on a commit and reads
// back. Only the app can post check runs under its own app ID, so a name
// found there is the app's own word.

/** The check that main's ruleset requires from the quantile-factory app. */
export const checkName = "Check squared";
/** The mark an organization owner's Allow leaves on a held commit. */
export const allowedMark = "Owner allowed";
/** The mark on a commit Renovate's workflow on main made. */
export const renovateMark = "Renovate commit";
/** The identifier of Check squared's Allow button. */
export const allowAction = "allow";

/**
 * A workflow on any branch can report All on any commit. So Check squared
 * passes only when the All job of a check.yaml run on that exact commit
 * passed; check.yaml is itself a file only an owner can allow. The app also
 * posts that result as its own All, which main's ruleset requires: GitHub
 * ignores Actions' All from workflow_dispatch runs, and Renovate dispatches
 * Check because its job-token pushes start no workflow.
 */
export const ciCheck = "All";
