#!/usr/bin/env node
// What npm installs as the `factory` command, once it is built to
// dist/factory.js. The command itself is one file per kind of computer,
// compiled by Bun and published in its own small package. npm installs only
// the one that fits, and this file starts it.
import { spawnSync } from "node:child_process";
import { chmodSync } from "node:fs";
import { createRequire } from "node:module";

const system = process.platform === "win32" ? "windows" : process.platform;
const file = process.platform === "win32" ? "factory.exe" : "factory";

function findBinary(): string | undefined {
  try {
    return createRequire(import.meta.url).resolve(
      `@quantile-co/factory-cli-${system}-${process.arch}/${file}`,
    );
  } catch {
    return undefined;
  }
}

const binary = findBinary();
if (binary === undefined) {
  console.error(`factory has no build for ${system} ${process.arch} yet.`);
  process.exitCode = 1;
} else {
  try {
    // npm does not always keep the "may be run" mark on a file that is not
    // listed under "bin".
    chmodSync(binary, 0o755);
  } catch {
    // Not ours to change, for example in a read-only install. Try to run it
    // anyway.
  }
  const { status, error } = spawnSync(binary, process.argv.slice(2), {
    stdio: "inherit",
  });
  if (error !== undefined)
    console.error(`factory could not start: ${error.message}`);
  process.exitCode = status ?? 1;
}
