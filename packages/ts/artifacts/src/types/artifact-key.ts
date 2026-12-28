// Where a blob lives in the artifact store. The store has two areas. Any
// job writes `unsigned`, so a reader trusts a blob there only if it matches a
// SHA-256 the writing job passed as a job output. Only Sign writes `signed`.

export type Area = "unsigned" | "signed";

function name(repository: string): string {
  const result = repository.split("/")[1] ?? "";
  if (!/^[\w.-]+$/.test(result)) throw new Error("Invalid repository");
  return result;
}

/** `<repository name>/<run>`: a run's unsigned file. */
export function unsignedKey(repository: string, run: string): string {
  if (!/^[0-9]+$/.test(run)) throw new Error("Invalid run");
  return `${name(repository)}/${run}`;
}
/** `<repository name>/push/<commit>`: what Sign passes Build's Push jobs. */
export function pushKey(repository: string, commit: string): string {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("Invalid commit");
  return `${name(repository)}/push/${commit}`;
}
/** `<repository name>/cache.json`: main's signed cache manifest. */
export function manifestKey(repository: string): string {
  return `${name(repository)}/cache.json`;
}
