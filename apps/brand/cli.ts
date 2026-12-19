#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { checkBrandAssets, generateBrandAssets } from "./assets.ts";

const outputRoot = fileURLToPath(new URL("../../etc/brand", import.meta.url));

const args = process.argv.slice(2);
if (args.length === 0) {
  await generateBrandAssets(outputRoot);
} else if (args.length === 1 && args[0] === "--check") {
  process.exitCode = await checkBrandAssets(outputRoot);
} else {
  console.error("Usage: factory-brand [--check]");
  process.exitCode = 2;
}
