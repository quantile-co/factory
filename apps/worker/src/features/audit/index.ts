// Audit's jobs, which the nightly audit workflow runs through Worker's index.ts:
//   audit code-quality  keep one issue tracking open Code Quality findings
import type { Context } from "../../types.ts";
import { syncCodeQuality } from "./github/handleCodeQualityJob.ts";

export async function main(context: Context): Promise<void> {
  if (context.args.join(" ") !== "code-quality")
    throw new Error("Usage: audit code-quality");
  const result = await syncCodeQuality({
    repository: context.runner.identity.repository,
    token: context.github.token,
    apiUrl: context.github.api,
    serverUrl: context.github.server,
  });
  console.log(`Code Quality tracking issue: ${result}`);
}
