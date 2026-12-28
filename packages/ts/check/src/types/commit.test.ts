import { expect, it } from "vitest";
import { type Commit, githubActionsBot, isJobTokenCommit } from "./commit.ts";

const jobToken: Commit = {
  sha: "a",
  author: { ...githubActionsBot },
  committer: { login: "web-flow" },
  commit: { verification: { verified: true } },
};

it("recognizes a commit GitHub signed for a workflow's job token", () => {
  expect(isJobTokenCommit(jobToken)).toBe(true);
});

it("refuses a commit that only looks like one", () => {
  for (const commit of [
    // A person's signed commit.
    {
      ...jobToken,
      author: { login: "aj-welch", id: 1 },
      committer: { login: "aj-welch" },
    },
    // The bot set as author through the API: GitHub leaves it unsigned.
    { ...jobToken, commit: { verification: { verified: false } } },
    // A signed commit that names the bot but was committed by someone else.
    { ...jobToken, committer: { login: "aj-welch" } },
    // Another account with the bot's login text but a different ID.
    { ...jobToken, author: { login: githubActionsBot.login, id: 2 } },
    // The bot's ID under another login.
    { ...jobToken, author: { login: "someone", id: githubActionsBot.id } },
    // An author or committer GitHub cannot match to an account.
    { ...jobToken, author: null },
    { ...jobToken, committer: null },
  ])
    expect(isJobTokenCommit(commit), JSON.stringify(commit)).toBe(false);
});
