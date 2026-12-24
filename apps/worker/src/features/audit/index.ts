// Audit's entry point, run from the pinned Factory source. Each job of the
// nightly audit workflow runs one audit.
//   index.ts code-quality  keep one issue tracking open Code Quality findings
import { runEntryPoint } from "../../adapters/github.ts";
import { syncCodeQuality } from "./quality.ts";

const env = process.env;

await runEntryPoint(async () => {
  const command = process.argv.slice(2).join(" ");
  if (command !== "code-quality")
    throw new Error("Usage: index.ts code-quality");
  const result = await syncCodeQuality({
    repository: env.GITHUB_REPOSITORY ?? "",
    token: env.GH_TOKEN ?? "",
    apiUrl: env.GITHUB_API_URL,
    serverUrl: env.GITHUB_SERVER_URL,
  });
  console.log(`Code Quality tracking issue: ${result}`);
});
