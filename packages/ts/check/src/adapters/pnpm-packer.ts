// Packs each package the repository publishes, the way `pnpm publish` would,
// so a check can look at what a user of the package gets. Packages are built
// before they are checked.
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Tool } from "@quantile-co/factory-runner/services/tool.ts";
import { CommandFailure } from "@quantile-co/factory-runner/types/command-failure.ts";
import type { Repository } from "../services/repository.ts";

/** A package as published: its directory, manifest and packed tarball. */
export interface PackedPackage {
  /** The package's directory, from the repository root. */
  readonly directory: string;
  /** Whether the manifest has `exports`, so there are types to resolve. */
  readonly hasExports: boolean;
  /** The tarball's absolute path; it is removed when the check ends. */
  readonly tarball: string;
}

interface Manifest {
  readonly directory: string;
  readonly hasExports: boolean;
}

function published(repository: Repository): Manifest[] {
  return repository
    .files(["package.json", ":(glob)**/package.json"], false)
    .flatMap((file) => {
      const manifest: unknown = JSON.parse(repository.read(file) ?? "{}");
      if (typeof manifest !== "object" || manifest === null) return [];
      if (!("name" in manifest) || !("version" in manifest)) return [];
      if ("private" in manifest && manifest.private === true) return [];
      return [{ directory: dirname(file), hasExports: "exports" in manifest }];
    });
}

/** Run `check` on each published package's tarball. */
export function forEachPackedPackage(
  repository: Repository,
  tool: Tool,
  check: (packed: PackedPackage) => void,
): void {
  const destination = mkdtempSync(join(tmpdir(), "factory-pack-"));
  try {
    for (const { directory, hasExports } of published(repository)) {
      const before = new Set(readdirSync(destination));
      const packed = tool.capture(
        "pnpm",
        ["pack", "--pack-destination", destination],
        { cwd: join(repository.root, directory) },
      );
      if (packed.status !== 0)
        throw new CommandFailure(
          packed.status,
          `pnpm pack failed in ${directory}:\n${packed.stdout}`,
        );
      for (const file of readdirSync(destination))
        if (!before.has(file))
          check({ directory, hasExports, tarball: join(destination, file) });
    }
  } finally {
    rmSync(destination, { recursive: true, force: true });
  }
}
