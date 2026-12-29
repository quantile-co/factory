// The repository's TypeScript source as one program: every file under
// apps/ts and packages/ts that is not a test, checked once by the TypeScript
// compiler. The factory command is one binary with no files beside it, so the
// built-in types come from the TypeScript the repository installs.
import { existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { ToolNotInstalled } from "@quantile-co/factory-runner/types/tool-not-installed.ts";
import ts from "@typescript/typescript6";

/** A program, and its files by their path from the root of the repository. */
export interface SourceProgram {
  readonly program: ts.Program;
  readonly files: ReadonlyMap<string, ts.SourceFile>;
}

/** Whether a file is source of ours, and not a test or a declaration file. */
const isSource = (file: string): boolean =>
  /\/(?:apps|packages)\/ts\/[^/]+\/src\//u.test(file) &&
  !/\.test\.|\.d\.ts$|\/node_modules\//u.test(file);

/**
 * The folder of lib.*.d.ts files of the repository's TypeScript: its own
 * lib folder, or since TypeScript 7 the one of its package for this kind of
 * computer.
 */
function libDirectory(root: string): string {
  const installed = join(root, "node_modules/typescript");
  if (!existsSync(installed)) throw new ToolNotInstalled("typescript");
  const real = realpathSync(installed);
  const platform = `typescript-${process.platform}-${process.arch}`;
  const found = [
    join(real, "lib"),
    join(dirname(real), "@typescript", platform, "lib"),
  ].find((directory) => existsSync(join(directory, "lib.d.ts")));
  if (found === undefined) throw new ToolNotInstalled("typescript");
  return found;
}

/** The settings every package shares, with the path aliases. */
function sharedOptions(root: string): ts.CompilerOptions {
  const config = ts.getParsedCommandLineOfConfigFile(
    join(root, "tsconfig.base.json"),
    { noEmit: true, jsx: ts.JsxEmit.Preserve, types: ["node"] },
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (problem) => {
        throw new Error(
          ts.flattenDiagnosticMessageText(problem.messageText, "\n"),
        );
      },
    },
  );
  if (config === undefined)
    throw new Error("Could not read tsconfig.base.json");
  return config.options;
}

/** The full path of every source file of ours under `root`. */
export function sourceFiles(root: string): readonly string[] {
  return ts.sys
    .readDirectory(
      root,
      [".ts", ".tsx"],
      ["**/node_modules", "**/dist", "**/.next"],
      ["apps/ts", "packages/ts"],
    )
    .filter(isSource);
}

/** `root` is the root of the repository, without a slash at its end. */
export function readProgram(root: string): SourceProgram {
  const lib = libDirectory(root);
  const options = sharedOptions(root);
  const names = sourceFiles(root);
  const host: ts.CompilerHost = {
    ...ts.createCompilerHost(options),
    getDefaultLibLocation: () => lib,
    getDefaultLibFileName: (given) =>
      join(lib, ts.getDefaultLibFileName(given)),
  };
  const program = ts.createProgram(names, options, host);
  const files = new Map(
    program
      .getSourceFiles()
      .filter((file) => isSource(file.fileName))
      .map((file) => [file.fileName.slice(root.length + 1), file]),
  );
  return { program, files };
}
