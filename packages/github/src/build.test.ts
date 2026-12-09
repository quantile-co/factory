import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { type BuildOptions, build } from "./build.ts";
import type { Execute } from "./index.ts";

const digest = `sha256:${"a".repeat(64)}`;
const image = `vcr.vercel.com/acme/site/worker@${digest}`;
let work: string;
let repo: string;
let runs: unknown[];
let calls: string[];

const git = (args: string[], input?: string, index?: string) =>
  execFileSync("git", args, {
    cwd: repo,
    input,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_INDEX_FILE: index,
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.invalid",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.invalid",
    },
  }).trim();
const ref = (name: string) => {
  try {
    return git(["rev-parse", "--verify", "-q", name]);
  } catch {
    return undefined;
  }
};
const ancestor = (a: string, b: string) => {
  try {
    git(["merge-base", "--is-ancestor", a, b]);
    return true;
  } catch {
    return false;
  }
};
const commit = (files: Record<string, string>) => {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(repo, dirname(name)), { recursive: true });
    writeFileSync(join(repo, name), content);
  }
  git(["add", "."]);
  git(["-c", "commit.gpgsign=false", "commit", "-qm", "source"]);
  return git(["rev-parse", "HEAD"]);
};
const production = () => ref("refs/heads/production");

// GitHub's REST API, served from the local fixture repository.
const github: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  const path = url.pathname.split("/").slice(4).join("/");
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  calls.push(`${method} ${path}`);
  expect(url.origin).toBe("https://api.github.com");
  expect(url.pathname.startsWith("/repos/acme/site/")).toBe(true);
  expect(new Headers(init?.headers).get("authorization")).toBe(
    "Bearer job-token",
  );
  const tree = (sha: string) =>
    git(["ls-tree", sha])
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [meta, path] = line.split("\t");
        const [mode, type, sha] = meta.split(" ");
        return { path, mode, type, sha };
      });
  const matching = /^git\/matching-refs\/heads\/(.+)$/.exec(path);
  const contents = /^contents\/(.+)$/.exec(path);
  const commitPath = /^git\/commits\/(\w+)$/.exec(path);
  const compare = /^compare\/(\w+)\.\.\.(\w+)$/.exec(path);
  const treePath = /^git\/trees\/(\w+)$/.exec(path);
  const refPath = /^git\/refs\/(.+)$/.exec(path);
  if (path === "actions/workflows/test.yaml/runs") {
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      branch: "main",
      status: "success",
    });
    return Response.json({
      workflow_runs: runs.filter(
        (run) =>
          (run as { head_sha: string }).head_sha ===
          url.searchParams.get("head_sha"),
      ),
    });
  }
  if (path === "git/ref/heads/main")
    return Response.json({ object: { sha: ref("refs/heads/main") } });
  if (matching) {
    const sha = ref(`refs/heads/${matching[1]}`);
    return Response.json(
      sha ? [{ ref: `refs/heads/${matching[1]}`, object: { sha } }] : [],
    );
  }
  if (contents)
    return Response.json({
      encoding: "base64",
      content: Buffer.from(
        git([
          "show",
          `${url.searchParams.get("ref")}:${decodeURIComponent(contents[1])}`,
        ]),
      ).toString("base64"),
    });
  if (method === "GET" && commitPath)
    return Response.json({
      message: `${git(["log", "-1", "--format=%B", commitPath[1]])}\n`,
      tree: { sha: git(["rev-parse", `${commitPath[1]}^{tree}`]) },
    });
  if (compare) {
    const [, base, head] = compare;
    return Response.json({
      status:
        base === head
          ? "identical"
          : ancestor(base, head)
            ? "ahead"
            : ancestor(head, base)
              ? "behind"
              : "diverged",
    });
  }
  if (method === "GET" && treePath)
    return Response.json({ tree: tree(treePath[1]) });
  if (method === "POST" && path === "git/trees") {
    if (!body.base_tree)
      return Response.json({
        sha: git(
          ["mktree"],
          body.tree
            .map(
              (e: Record<string, string>) =>
                `${e.mode} ${e.type} ${e.sha}\t${e.path}\n`,
            )
            .join(""),
        ),
      });
    const index = join(work, "index");
    const run = (args: string[], input?: string) => git(args, input, index);
    run(["read-tree", body.base_tree]);
    for (const entry of body.tree) {
      run(["rm", "--cached", "-r", "-q", "--ignore-unmatch", entry.path]);
      if (entry.content !== undefined)
        run([
          "update-index",
          "--add",
          "--cacheinfo",
          `${entry.mode},${run(["hash-object", "-w", "--stdin"], entry.content)},${entry.path}`,
        ]);
      else if (entry.sha)
        run(["read-tree", `--prefix=${entry.path}/`, entry.sha]);
    }
    return Response.json({ sha: run(["write-tree"]) });
  }
  if (method === "POST" && path === "git/commits")
    return Response.json({
      sha: git(
        [
          "commit-tree",
          body.tree,
          ...body.parents.flatMap((sha: string) => ["-p", sha]),
        ],
        body.message,
      ),
      verification: { verified: true },
    });
  if (method === "POST" && path === "git/refs") {
    if (ref(body.ref)) return new Response("exists", { status: 422 });
    git(["update-ref", body.ref, body.sha]);
    return Response.json({});
  }
  if (method === "PATCH" && refPath) {
    const old = ref(`refs/${refPath[1]}`) ?? "";
    expect(body.force).toBe(false);
    if (!ancestor(old, body.sha))
      return new Response("not fast-forward", { status: 422 });
    git(["update-ref", `refs/${refPath[1]}`, body.sha, old]);
    return Response.json({});
  }
  throw new Error(`Unexpected GitHub call ${method} ${path}`);
};

// The job's OIDC endpoint and Vercel's token exchange and revocation.
const request: typeof fetch = async (input, init) => {
  const url = String(input);
  if (url.startsWith("https://api.github.com/")) return github(input, init);
  calls.push(url);
  if (url === "https://oidc.example/token") {
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "bearer oidc-request",
    );
    return Response.json({ value: "github-identity" });
  }
  const form = new URLSearchParams(String(init?.body));
  expect(form.get("client_id")).toBe("cl_inrfNy8noLlhRrGbPEm0z47woXNcJVZ0");
  if (url === "https://api.vercel.com/login/oauth/token") {
    expect(Object.fromEntries(form)).toMatchObject({
      team_id_or_slug: "team_acme",
      subject_token: "github-identity",
    });
    return Response.json({ access_token: "vcr-token" });
  }
  expect(url).toBe("https://api.vercel.com/login/oauth/token/revoke");
  expect(form.get("token")).toBe("vcr-token");
  return Response.json({});
};

// Nix builds the archive; skopeo pushes it and reports the digest.
const execute: Execute = async (program, args, execution) => {
  calls.push(`${program} ${args[0] === "--policy" ? args[2] : args[0]}`);
  if (program === "nix") {
    expect(args).toEqual([
      "build",
      ".#worker-image",
      "--no-link",
      "--print-out-paths",
    ]);
    return "/nix/store/worker-image.tar.gz";
  }
  expect(program).toBe("skopeo");
  const authfile = args[args.indexOf("--authfile") + 1];
  expect(dirname(dirname(authfile))).toBe(work);
  if (args[0] === "login") {
    expect(execution?.input).toBe("vcr-token");
    expect(args.at(-1)).toBe("vcr.vercel.com");
    writeFileSync(authfile, "{}");
  } else if (args[2] === "copy") {
    expect(args.slice(-2)).toEqual([
      "docker-archive:/nix/store/worker-image.tar.gz",
      `docker://vcr.vercel.com/acme/site/worker:${ref("refs/heads/main")}`,
    ]);
    writeFileSync(args[args.indexOf("--digestfile") + 1], digest);
  } else expect(args.at(-1)).toBe(`docker://${image}`);
  return "";
};

const release = async (sha: string) => {
  calls = [];
  const summary = join(work, "summary");
  writeFileSync(summary, "");
  const options: BuildOptions = {
    repository: "acme/site",
    sha,
    token: "job-token",
    oidc: { url: "https://oidc.example/token", token: "oidc-request" },
    team: { id: "team_acme", slug: "acme" },
    project: "site",
    daemons: [
      {
        name: "worker",
        installable: ".#worker-image",
        containerfile: "worker/Containerfile",
      },
    ],
    scratchDirectory: work,
    summaryFile: summary,
    request,
  };
  try {
    const result = await build(options, execute);
    return { result, summary: readFileSync(summary, "utf8") };
  } catch (error) {
    return { error: String(error), summary: readFileSync(summary, "utf8") };
  } finally {
    expect(
      execFileSync("find", [work, "-maxdepth", "1", "-name", "vcr-*"], {
        encoding: "utf8",
      }),
    ).toBe("");
  }
};
const tested = (sha: string) => ({
  head_sha: sha,
  path: ".github/workflows/test.yaml",
  conclusion: "success",
});

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "factory-build-"));
  repo = join(work, "repo");
  mkdirSync(repo);
  git(["init", "-q", "-b", "main"]);
  runs = [];
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

it("stages the tested main tree with only the image pin and workflows changed", async () => {
  const first = commit({
    "apps/web/page.tsx": "page v1\n",
    "worker/Containerfile":
      "# Placeholder on main.\nFROM worker:unreleased\nUSER 65534:65534\n",
    ".github/workflows/check.yaml": "name: Check\n",
    ".github/renovate.json": "{}\n",
  });
  runs = [tested(first)];
  const created = await release(first);
  const head = production();
  expect(created.result).toBe(head);
  expect(git(["rev-list", "--parents", "-n", "1", head ?? ""])).toBe(head);
  expect(git(["log", "-1", "--format=%B", head ?? ""])).toBe(
    `release: main ${first.slice(0, 7)}\n\nSource-Commit: ${first}\nImage: ${image}`,
  );
  expect(git(["show", `${head}:worker/Containerfile`])).toBe(
    `# Placeholder on main.\nFROM ${image}\nUSER 65534:65534`,
  );
  expect(git(["diff", "--name-status", first, head ?? ""]).split("\n")).toEqual(
    ["D\t.github/workflows/check.yaml", "M\tworker/Containerfile"],
  );
  expect(created.summary).toContain(image);
  // The image is pushed before production moves, and the token is revoked.
  expect(calls.indexOf("skopeo inspect")).toBeLessThan(
    calls.indexOf("POST git/refs"),
  );
  expect(calls).toContain("https://api.vercel.com/login/oauth/token/revoke");

  // Rerunning the same main revision changes nothing and pushes nothing.
  const again = await release(first);
  expect(again.result).toBeUndefined();
  expect(again.summary).toContain("already releases");
  expect(calls.some((call) => call.startsWith("nix"))).toBe(false);
  expect(production()).toBe(head);

  // The next main revision fast-forwards production from its last release.
  const second = commit({ "apps/web/page.tsx": "page v2\n" });
  runs.push(tested(second));
  const advanced = await release(second);
  expect(advanced.error).toBeUndefined();
  expect(git(["rev-parse", `${production()}^`])).toBe(head);
  expect(git(["show", `${production()}:apps/web/page.tsx`])).toBe("page v2");
  expect(calls).toContain("PATCH git/refs/heads/production");
});

it("refuses an untested, superseded, rewound or foreign revision", async () => {
  const containerfile = { "worker/Containerfile": "FROM worker:unreleased\n" };
  const first = commit({ ...containerfile, "apps/web/page.tsx": "v1\n" });

  // Test has not passed on main for this exact revision.
  for (const run of [
    { ...tested(first), path: ".github/workflows/check.yaml" },
    { ...tested(first), conclusion: "failure" },
  ]) {
    runs = [run];
    const untested = await release(first);
    expect(untested.error).toContain("run Test first");
    expect(calls).toEqual([`GET actions/workflows/test.yaml/runs`]);
  }

  runs = [tested(first)];
  expect((await release(first)).error).toBeUndefined();
  const second = commit({ "apps/web/page.tsx": "v2\n" });
  runs.push(tested(second));

  // main moved on while an older run was queued.
  const stale = await release(first);
  expect(stale.result).toBeUndefined();
  expect(stale.summary).toContain("no longer points");
  expect(calls.some((call) => /^(POST|PATCH|nix)/.test(call))).toBe(false);

  // main was reset behind what production already released.
  expect((await release(second)).error).toBeUndefined();
  const released = production();
  git(["reset", "-q", "--hard", first]);
  const rewound = await release(first);
  expect(rewound.error).toContain("off main's history");
  expect(production()).toBe(released);

  // Someone pushed a hand-made commit to production.
  git(["update-ref", "refs/heads/production", second]);
  git(["reset", "-q", "--hard", second]);
  const foreign = await release(second);
  expect(foreign.error).toContain("not a Build commit");
  expect(production()).toBe(second);

  // A Containerfile Build cannot pin unambiguously.
  git(["update-ref", "-d", "refs/heads/production"]);
  const third = commit({
    "worker/Containerfile": "FROM base AS one\nFROM one\n",
  });
  runs.push(tested(third));
  const ambiguous = await release(third);
  expect(ambiguous.error).toContain("exactly one FROM line");
  expect(production()).toBeUndefined();
});
