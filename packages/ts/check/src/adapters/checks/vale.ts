// Vale: prose style in Markdown.
import { configFlag } from "../../services/repository.ts";
import type { RepositoryCheck } from "../../services/run.ts";

export const vale: RepositoryCheck = {
  name: "vale",
  // Agent guidance, test fixtures and legal notices keep their wording, and
  // the changelog repeats commit subjects as they were written.
  paths: [
    "*.md",
    ":(exclude,glob)**/AGENTS.md",
    ":(exclude,glob)nix/**/fixtures/**",
    ":(exclude,glob)etc/license/**",
    ":(exclude)NOTICE.md",
    ":(exclude)CHANGELOG.md",
  ],
  run: ({ repository, tool, paths }) => {
    const files = repository.files(paths, true);
    if (files.length > 0)
      tool.run("vale", [
        "--no-global",
        ...configFlag(repository, "--config", ".vale.ini"),
        "--",
        ...files,
      ]);
  },
};
