import { isText } from "../../services/repository.ts";
import type { RepositoryCheck } from "../../services/run.ts";
// Permalinks: a GitHub link pins a full commit, since a branch or tag moves.
import { failWith } from "../../types/check.ts";

const githubLink =
  /github\.com\/[^/\s<>"'`]+\/[^/\s<>"'`]+\/(?:blob|tree)\/(?<ref>[^/\s?#<>"'`()]+)/gu;
const fullSha = /^[0-9a-f]{40}$/u;

/** The GitHub blob and tree links in `source` that name a branch or tag. */
function unpinnedLinks(source: string): string[] {
  return [...source.matchAll(githubLink)]
    .filter((match) => !fullSha.test(match.groups?.ref ?? ""))
    .map(([link]) => link);
}

export const permalinks: RepositoryCheck = {
  name: "permalinks",
  // Copied Semgrep packs keep upstream documentation links.
  paths: [".", ":(exclude,glob).semgrep/packs/**"],
  run: ({ repository, paths }) => {
    failWith(
      "GitHub links must name a full commit SHA",
      repository
        .files(paths, false)
        .filter((file) => isText(repository, file))
        .flatMap((file) =>
          unpinnedLinks(repository.read(file) ?? "").map(
            (link) => `${file}: ${link}`,
          ),
        ),
    );
  },
};
