/** A file of the repository: its path from the root, and its text when it is a test. */
export interface RepositoryFile {
  readonly path: string;
  readonly text?: string | undefined;
}

const isTest = (path: string) =>
  /\.test\.tsx?$|(^|\/)test_[^/]*\.py$/.test(path);
const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/"));

/**
 * The snapshot files that no test asks for any more, in both languages.
 *
 * A file in a `__snapshots__` folder belongs to a test in the folder above it, and that test
 * names it: `toMatchFileSnapshot("./__snapshots__/name.ext")` or `external_file("__snapshots__/name.ext")`.
 * When a test is deleted or renamed, neither Vitest nor inline-snapshot notices the file it left behind.
 */
export function findUnusedSnapshots(
  files: readonly RepositoryFile[],
): string[] {
  const tests = files.filter((file) => isTest(file.path));
  return files
    .map((file) => file.path)
    .filter((path) => path.includes("/__snapshots__/"))
    .filter((path) => {
      const [folder = "", name = ""] = path.split("/__snapshots__/");
      const namesIt = (test: RepositoryFile) =>
        folderOf(test.path) === folder &&
        (test.text ?? "").includes(`__snapshots__/${name}`);
      return !tests.some(namesIt);
    })
    .toSorted();
}
