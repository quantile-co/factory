import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

const root = `git+${new URL("../../", import.meta.url).href}`;

it("runs the packaged CLI and bundled API discovery without host tools or credentials", () => {
  const output = execFileSync(
    "nix",
    ["build", `${root}#langfuse`, "--no-link", "--print-out-paths"],
    { encoding: "utf8", timeout: 180_000 },
  ).trim();
  const home = mkdtempSync(join(tmpdir(), "factory-langfuse-"));
  try {
    const run = (...args: string[]) =>
      execFileSync(join(output, "bin/langfuse"), args, {
        cwd: home,
        env: { HOME: home, PATH: "/no-host-tools" },
        encoding: "utf8",
        timeout: 30_000,
      });
    expect(run("api", "--help")).toContain("Resources:");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 210_000);
