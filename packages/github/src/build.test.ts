import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { type BuildOptions, build } from "./build.ts";
import type { Execute } from "./index.ts";

const sha = "0123456789abcdef0123456789abcdef01234567";
const digest = (name: string) =>
  `sha256:${(name === "worker" ? "a" : "b").repeat(64)}`;
let work: string;
let calls: string[];

// The job's OIDC endpoint and Vercel's token exchange and revocation.
const request: typeof fetch = async (input, init) => {
  const url = new Request(input).url;
  calls.push(url);
  if (url === "https://oidc.example/token") {
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "bearer oidc-request",
    );
    return Response.json({ value: "github-identity" });
  }
  const form = new URLSearchParams(init?.body as string);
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

// Nix builds each archive; skopeo pushes it and reports the digest.
const execute: Execute = async (program, args, execution) => {
  calls.push(`${program} ${args[0] === "--policy" ? args[2] : args[0]}`);
  expect(JSON.stringify(args)).not.toMatch(/token|identity|oidc-request/);
  if (program === "nix") {
    expect(args).toEqual([
      "build",
      expect.stringMatching(/^\.#(worker|mailer)-image$/),
      "--no-link",
      "--print-out-paths",
    ]);
    return `/nix/store/${args[1].slice(2)}.tar.gz`;
  }
  expect(program).toBe("skopeo");
  const authfile = args[args.indexOf("--authfile") + 1];
  expect(dirname(dirname(authfile))).toBe(work);
  if (args[0] === "login") {
    expect(execution?.input).toBe("vcr-token");
    expect(args.at(-1)).toBe("vcr.vercel.com");
    writeFileSync(authfile, "{}");
  } else if (args[2] === "copy") {
    const name = /\/nix\/store\/(\w+)-image/.exec(args.at(-2) ?? "")?.[1] ?? "";
    expect(args.at(-1)).toBe(
      `docker://vcr.vercel.com/acme/site/${name}:${sha}`,
    );
    writeFileSync(args[args.indexOf("--digestfile") + 1], digest(name));
  } else
    expect(args.at(-1)).toMatch(
      /^docker:\/\/vcr\.vercel\.com\/acme\/site\/\w+@sha256:/,
    );
  return "";
};

const run = async (overrides: Partial<BuildOptions> = {}) => {
  calls = [];
  const summary = join(work, "summary");
  writeFileSync(summary, "");
  try {
    const result = await build(
      {
        sha,
        oidc: { url: "https://oidc.example/token", token: "oidc-request" },
        team: { id: "team_acme", slug: "acme" },
        project: "site",
        daemons: [
          { name: "worker", installable: ".#worker-image" },
          { name: "mailer", installable: ".#mailer-image" },
        ],
        scratchDirectory: work,
        summaryFile: summary,
        request,
        ...overrides,
      },
      execute,
    );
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

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "factory-build-"));
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

it("pushes each daemon tagged with the revision and revokes each token", async () => {
  const { result, error, summary } = await run();
  expect(error).toBeUndefined();
  expect(result).toEqual([
    `vcr.vercel.com/acme/site/worker@${digest("worker")}`,
    `vcr.vercel.com/acme/site/mailer@${digest("mailer")}`,
  ]);
  expect(
    calls.filter((call) => call.endsWith("/login/oauth/token/revoke")),
  ).toHaveLength(2);
  // Each token is revoked after its image is pushed and verified.
  expect(calls.indexOf("skopeo inspect")).toBeLessThan(
    calls.indexOf("https://api.vercel.com/login/oauth/token/revoke"),
  );
  for (const image of result ?? []) expect(summary).toContain(image);
  expect(summary).toContain(`pushing \`${sha}\` to \`production\``);
});

it("revokes the token and cleans up when a push fails", async () => {
  const failing: Execute = async (program, args, execution) => {
    if (args[2] === "copy") throw new Error("registry unavailable");
    return execute(program, args, execution);
  };
  calls = [];
  const summary = join(work, "summary");
  writeFileSync(summary, "");
  await expect(
    build(
      {
        sha,
        oidc: { url: "https://oidc.example/token", token: "oidc-request" },
        team: { id: "team_acme", slug: "acme" },
        project: "site",
        daemons: [{ name: "worker", installable: ".#worker-image" }],
        scratchDirectory: work,
        summaryFile: summary,
        request,
      },
      failing,
    ),
  ).rejects.toThrow("registry unavailable");
  expect(calls.at(-1)).toBe("https://api.vercel.com/login/oauth/token/revoke");
  expect(readFileSync(summary, "utf8")).toBe("");
});

it("refuses an invalid identity before building anything", async () => {
  for (const overrides of [
    { sha: "main" },
    { sha: sha.slice(0, 7) },
    { team: { id: "acme", slug: "acme" } },
    { project: "../site" },
    { daemons: [{ name: "Worker:latest", installable: ".#worker-image" }] },
    { scratchDirectory: "relative" },
  ]) {
    const { error } = await run(overrides);
    expect(error).toContain("Invalid build identity");
    expect(calls).toEqual([]);
  }
});
