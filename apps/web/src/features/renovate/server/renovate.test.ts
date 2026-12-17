import { createHash, generateKeyPairSync, verify } from "node:crypto";
import { expect, it } from "vitest";
import {
  renovateAppId,
  renovateToken,
} from "@/features/renovate/server/renovate.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const apiKey = "endpoint-key";
const env = {
  QUANTILE_RENOVATE_GITHUB_APP_PRIVATE_KEY: privateKey
    .export({ type: "pkcs8", format: "pem" })
    .toString(),
  QUANTILE_RENOVATE_ENDPOINT_KEY_SHA256: createHash("sha256")
    .update(apiKey)
    .digest("hex"),
};
const now = 1_800_000_000;
const call = (key?: string) =>
  new Request("https://example.test/api/renovate", {
    headers: key === undefined ? {} : { "X-API-Key": key },
  });

function github(tokenLifetime = 3600) {
  const calls: { method: string; url: string; jwt: string }[] = [];
  const request: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    const url = input instanceof Request ? input.url : input.toString();
    calls.push({
      method: init?.method ?? "GET",
      url,
      jwt: (headers.get("authorization") ?? "").replace(/^Bearer /, ""),
    });
    if (url.endsWith("/orgs/quantile-co/installation"))
      return Response.json({ id: 77 });
    return Response.json(
      {
        token: "ghs_example",
        expires_at: new Date((now + tokenLifetime) * 1000).toISOString(),
      },
      { status: 201 },
    );
  };
  return { calls, request };
}

it("returns Basic credentials that Git and the GitHub APIs accept, cached until shortly before expiry", async () => {
  const { calls, request } = github();
  const response = await renovateToken(call(apiKey), env, request, now);

  expect(response.status).toBe(200);
  expect(await response.text()).toBe(
    `Basic ${Buffer.from("x-access-token:ghs_example").toString("base64")}`,
  );
  expect(response.headers.get("cache-control")).toBe("private, max-age=3000");
  expect(response.headers.get("vercel-cdn-cache-control")).toBe("no-store");
  expect(calls.map(({ method, url }) => `${method} ${url}`)).toEqual([
    "GET https://api.github.com/orgs/quantile-co/installation",
    "POST https://api.github.com/app/installations/77/access_tokens",
  ]);

  const [header, claims, signature] = calls[0].jwt.split(".");
  expect(
    verify(
      "sha256",
      Buffer.from(`${header}.${claims}`),
      publicKey,
      Buffer.from(signature, "base64url"),
    ),
  ).toBe(true);
  expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toEqual({
    iat: now - 60,
    exp: now + 540,
    iss: renovateAppId,
  });
});

it("keeps the minimum cache time when the token expires within the refresh margin", async () => {
  const response = await renovateToken(
    call(apiKey),
    env,
    github(300).request,
    now,
  );
  expect(response.headers.get("cache-control")).toBe("private, max-age=10");
});

it("rejects a missing or wrong API key before calling GitHub", async () => {
  for (const key of [undefined, "", "endpoint-key-2", "endpoint-ke"]) {
    const { calls, request } = github();
    const response = await renovateToken(call(key), env, request, now);
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(calls).toEqual([]);
  }
});

it("refuses to serve until both production variables are set", async () => {
  for (const missing of [
    "QUANTILE_RENOVATE_GITHUB_APP_PRIVATE_KEY",
    "QUANTILE_RENOVATE_ENDPOINT_KEY_SHA256",
  ]) {
    const { calls, request } = github();
    const response = await renovateToken(
      call(apiKey),
      { ...env, [missing]: undefined },
      request,
      now,
    );
    expect(response.status).toBe(500);
    expect(calls).toEqual([]);
  }
});

it("reports a GitHub failure without passing GitHub's body through", async () => {
  const request: typeof fetch = async () =>
    new Response("ghs_leaked", { status: 404 });
  const response = await renovateToken(call(apiKey), env, request, now);
  expect(response.status).toBe(502);
  expect(await response.text()).not.toContain("ghs_");
  expect(response.headers.get("cache-control")).toBe("no-store");
});
