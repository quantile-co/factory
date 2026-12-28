import { generateKeyPairSync, verify } from "node:crypto";
import { expect, it } from "vitest";
import { github, repository } from "../test/fake-github.ts";
import {
  appJwt,
  GitHubError,
  installationClient,
  isGitHubStatus,
  isOwner,
  repositoryInstallation,
} from "./github-client.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

it("signs a ten-minute App JWT that starts a minute early", () => {
  const now = 1_800_000_000;
  const [header = "", claims = "", signature = ""] = appJwt(
    "4242",
    pem,
    now,
  ).split(".");
  expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toEqual({
    iat: now - 60,
    exp: now + 540,
    iss: "4242",
  });
  expect(
    verify(
      "sha256",
      Buffer.from(`${header}.${claims}`),
      publicKey,
      Buffer.from(signature, "base64url"),
    ),
  ).toBe(true);
});

it("limits the installation token to one repository and calls with it", async () => {
  const fake = github();
  const seen: (string | null)[] = [];
  const request: typeof fetch = async (input, init) => {
    seen.push(new Headers(init?.headers).get("Authorization"));
    return fake.request(input, init);
  };
  const client = await installationClient("jwt", 9, "factory", request);
  expect(await client("/repos/quantile-co/factory")).toEqual(repository);
  expect(fake.calls).toEqual([
    {
      method: "POST",
      path: "/app/installations/9/access_tokens",
      body: { repositories: ["factory"] },
    },
    { method: "GET", path: "/repos/quantile-co/factory", body: undefined },
  ]);
  expect(seen).toEqual(["Bearer jwt", "token ghs_factory"]);
});

it("finds a repository's installation by name", async () => {
  const fake = github();
  const found = await repositoryInstallation(
    "jwt",
    "quantile-co/factory",
    fake.request,
  );
  expect(found.repository).toEqual(repository);
  expect(fake.calls.map(({ path }) => path)).toEqual([
    "/repos/quantile-co/factory/installation",
    "/app/installations/9/access_tokens",
    "/repos/quantile-co/factory",
  ]);
});

it("fails with the step and status only, never the token or the body", async () => {
  const request: typeof fetch = async (input) =>
    new Request(input).url.endsWith("/access_tokens")
      ? Response.json({ token: "ghs_secret", expires_at: "" }, { status: 201 })
      : new Response("ghs_secret leaked", { status: 503 });
  const client = await installationClient("jwt", 9, "factory", request);
  const error: unknown = await client("/repos/x/y").catch(
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(GitHubError);
  expect(error).toMatchObject({
    kind: "upstream",
    status: 503,
    message: "GitHub /repos/x/y request failed with 503",
  });
  expect(isGitHubStatus(error, 404, 503)).toBe(true);
  expect(isGitHubStatus(error, 404)).toBe(false);
  expect(isGitHubStatus(new Error("503"), 503)).toBe(false);
});

it("counts only an active admin as an owner", async () => {
  for (const [role, state, expected] of [
    ["admin", "active", true],
    ["member", "active", false],
    ["admin", "pending", false],
  ] as const) {
    const client = async (): Promise<unknown> => ({ role, state });
    expect(await isOwner(client, "quantile-co", "aj-welch")).toBe(expected);
  }
  const fake = github({ role: "none" });
  const client = await installationClient("jwt", 9, "factory", fake.request);
  expect(await isOwner(client, "quantile-co", "a b")).toBe(false);
  expect(fake.calls.at(-1)?.path).toBe("/orgs/quantile-co/memberships/a%20b");
  const failing = async (): Promise<unknown> => {
    throw new GitHubError("membership", 500);
  };
  await expect(isOwner(failing, "quantile-co", "aj-welch")).rejects.toThrow(
    "500",
  );
});
