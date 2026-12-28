// How an entry point exits. Worker's and the CLI's index.ts call these; a
// job or a command only throws.

/**
 * Print a failure's message and set the process's exit code: 130 when the
 * entry point was cancelled, a command's own exit code, or 1.
 */
export function reportFailure(error: unknown, cancelled = false): void {
  console.error(error instanceof Error ? error.message : String(error));
  // Any thrown value may carry an exit code; the check below reads it.
  const code = (error as { exitCode?: unknown }).exitCode;
  process.exitCode = cancelled ? 130 : typeof code === "number" ? code : 1;
}

/**
 * Run an entry point's `main`, cancelling it on SIGINT or SIGTERM, and exit
 * with its failure's code.
 */
export async function runEntryPoint(
  main: (signal: AbortSignal) => Promise<void>,
): Promise<void> {
  const abort = new AbortController();
  for (const name of ["SIGINT", "SIGTERM"] as const)
    process.once(name, () => abort.abort());
  try {
    await main(abort.signal);
  } catch (error) {
    reportFailure(error, abort.signal.aborted);
  }
}
