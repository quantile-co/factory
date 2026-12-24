import { fileURLToPath } from "node:url";
import { checkBrandAssets, generateBrandAssets } from "./assets.ts";

const outputRoot = fileURLToPath(new URL("../../../brand", import.meta.url));

const args = process.argv.slice(2);
if (args.length === 0) {
  await generateBrandAssets(outputRoot);
} else if (args.length === 1 && args[0] === "--check") {
  process.exitCode = await checkBrandAssets(outputRoot);
} else {
  console.error("Usage: generate.ts [--check]");
  process.exitCode = 2;
}
