import { generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import { expect, it } from "vitest";
import { verifyActionsToken } from "./oidc-verifier.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const now = 1_800_000_000;
const claims = {
  iss: "https://token.actions.githubusercontent.com",
  aud: "quantile-factory",
  exp: now + 300,
  nbf: now - 10,
  repository: "quantile-co/factory",
};

const encode = (value: object): string =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

function token(
  overrides: object = {},
  key: KeyObject = privateKey,
  header: object = { alg: "RS256", kid: "actions-1" },
): string {
  const unsigned = `${encode(header)}.${encode({ ...claims, ...overrides })}`;
  return `${unsigned}.${sign("sha256", Buffer.from(unsigned), key).toString("base64url")}`;
}

const jwks: typeof fetch = async () =>
  Response.json({
    keys: [{ ...publicKey.export({ format: "jwk" }), kid: "actions-1" }],
  });

const verified = async (value: string): Promise<unknown> =>
  verifyActionsToken(value, "quantile-factory", jwks, now);

it("returns the claims of a current token GitHub Actions signed for the audience", async () => {
  expect(await verified(token())).toMatchObject({
    repository: "quantile-co/factory",
  });
  // GitHub's clock may run up to a minute ahead.
  expect(await verified(token({ nbf: now + 60 }))).toBeDefined();
  expect(await verified(token({ nbf: undefined }))).toBeDefined();
});

it("refuses another audience, issuer, time, key, algorithm or shape", async () => {
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  for (const value of [
    token({ aud: "https://github.com/quantile-co" }),
    token({ iss: "https://example.test" }),
    token({ exp: now }),
    token({ exp: String(now + 300) }),
    token({ nbf: now + 61 }),
    token({}, other),
    token({}, privateKey, { alg: "RS256", kid: "actions-2" }),
    token({}, privateKey, { alg: "none", kid: "actions-1" }),
    "not.a.jwt",
    "only.two",
    `${token()}.extra`,
    "",
  ])
    expect(await verified(value), value).toBeUndefined();
});

it("reads GitHub's keys only for a well-formed token, and fails when they are unavailable", async () => {
  let calls = 0;
  const down: typeof fetch = async () => {
    calls += 1;
    return new Response("", { status: 503 });
  };
  expect(
    await verifyActionsToken("not.a.jwt", "quantile-factory", down, now),
  ).toBeUndefined();
  expect(calls).toBe(0);
  await expect(
    verifyActionsToken(token(), "quantile-factory", down, now),
  ).rejects.toMatchObject({ kind: "upstream", status: 503 });
});
