import { createHmac, generateKeyPairSync, sign } from "node:crypto";
import { context, propagation, SpanKind, trace } from "@opentelemetry/api";
import {
  afterEach,
  beforeEach,
  expect,
  it,
  type MockInstance,
  vi,
} from "vitest";
import { githubWebhook } from "@/features/github/server/githubHandler.ts";
import { markRenovateCommits } from "@/features/renovate/server/renovateHandler.ts";
import { register } from "@/instrumentation.ts";

// Every value that must never reach a span. Each is distinctive, so a match in
// the exported JSON means it leaked.
const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString();
const keyBody = privateKey.split("\n")[1];
const webhookSecret = "secret-webhook-secret";
const installationToken = "ghs_secretinstallationtoken";
const ingestionKey = "secret-ingestion-key";
const queryValue = "secret-query-value";
const bodyMarker = "secret-webhook-body";
const sha = "c0ffee".padEnd(40, "0");
// GitHub Actions' OIDC signing key, and a token from Renovate's workflow.
const actions = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwks = {
  keys: [{ ...actions.publicKey.export({ format: "jwk" }), kid: "k" }],
};
const encode = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const workflow =
  "quantile-co/factory/.github/workflows/renovate.yaml@refs/heads/main";
const unsignedToken = `${encode({ alg: "RS256", kid: "k" })}.${encode({
  iss: "https://token.actions.githubusercontent.com",
  aud: "quantile-factory",
  exp: Math.floor(Date.now() / 1000) + 300,
  repository: "quantile-co/factory",
  repository_owner_id: "215202076",
  ref: "refs/heads/main",
  workflow_ref: workflow,
  job_workflow_ref: workflow,
})}`;
const oidcToken = `${unsignedToken}.${sign("sha256", Buffer.from(unsignedToken), actions.privateKey).toString("base64url")}`;

const events = ["SIGINT", "SIGTERM", "beforeExit"] as const;
const originalListeners = new Map(
  events.map((event) => [event, process.listeners(event)]),
);
let registration: MockInstance<typeof trace.setGlobalTracerProvider>;
let transport: MockInstance<typeof fetch>;

beforeEach(async () => {
  registration = vi.spyOn(trace, "setGlobalTracerProvider");
  // Intercept the exporter's fetch; no network connection opens.
  transport = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => Response.json({}));
  vi.stubEnv("NEXT_RUNTIME", "nodejs");
  vi.stubEnv("NEXT_OTEL_VERBOSE", undefined);
  vi.stubEnv(
    "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
    "https://ingest.example.test/v1/traces",
  );
  vi.stubEnv(
    "OTEL_EXPORTER_OTLP_TRACES_HEADERS",
    `authorization=Bearer%20${ingestionKey}`,
  );
  await register();
});
afterEach(async () => {
  for (const [provider] of registration.mock.calls)
    await (
      provider as typeof provider & { shutdown?: () => Promise<void> }
    ).shutdown?.();
  trace.disable();
  context.disable();
  propagation.disable();
  for (const event of events)
    for (const listener of process.listeners(event))
      if (originalListeners.get(event)?.includes(listener) !== true)
        process.removeListener(event, listener);
  delete (globalThis as { __factoryTracingRegistration?: Promise<void> })
    .__factoryTracingRegistration;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

// GitHub, with each call traced as Next's patched fetch does: a client span
// named for the full URL, with the URL as an attribute.
const github: typeof fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : input.toString();
  const method = init?.method ?? "GET";
  return trace.getTracer("next.js").startActiveSpan(
    `fetch ${method} ${url}`,
    {
      kind: SpanKind.CLIENT,
      attributes: { "http.url": url, "http.method": method },
    },
    async (span) => {
      span.end();
      const { pathname } = new URL(url);
      if (pathname.endsWith("/installation")) return Response.json({ id: 7 });
      if (pathname.endsWith("/access_tokens"))
        return Response.json(
          { token: installationToken, expires_at: "2030-01-01T00:00:00Z" },
          { status: 201 },
        );
      if (pathname.endsWith("/.well-known/jwks")) return Response.json(jwks);
      if (pathname.includes("/compare/"))
        return Response.json({
          files: [{ filename: "flake.nix" }],
          commits: [],
          total_commits: 0,
        });
      if (pathname.endsWith("/status")) return Response.json({ statuses: [] });
      if (pathname.endsWith("/actions/runs"))
        return Response.json({ workflow_runs: [] });
      if (pathname.includes("/commits/") && pathname.endsWith("/check-runs"))
        return Response.json({ check_runs: [] });
      if (pathname.includes("/commits/"))
        return Response.json({
          sha,
          author: { login: "github-actions[bot]", id: 41898282 },
          committer: { login: "web-flow" },
          commit: { verification: { verified: true } },
          files: [{ filename: "flake.lock" }],
        });
      if (method === "GET")
        return Response.json({
          name: "factory",
          full_name: "quantile-co/factory",
          default_branch: "main",
          owner: { login: "quantile-co" },
        });
      return Response.json({}, { status: 201 });
    },
  );
};

// A route call inside the server span Next opens for each request.
async function serve(
  request: Request,
  handler: () => Promise<Response>,
): Promise<Response> {
  const { pathname, search } = new URL(request.url);
  return trace.getTracer("next.js").startActiveSpan(
    request.method,
    {
      kind: SpanKind.SERVER,
      attributes: {
        "http.method": request.method,
        "http.target": `${pathname}${search}`,
        "http.route": pathname,
      },
    },
    async (span) => {
      const response = await handler();
      span.updateName(`${request.method} ${pathname}${search}`);
      span.end();
      return response;
    },
  );
}

// Each ended span is one export request under SimpleSpanProcessor.
async function exported(count: number) {
  await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(count));
  for (const [url, options] of transport.mock.calls) {
    expect(url instanceof Request ? url.url : url.toString()).toBe(
      "https://ingest.example.test/v1/traces",
    );
    expect(new Headers(options?.headers).get("authorization")).toBe(
      `Bearer ${ingestionKey}`,
    );
  }
  const bodies = transport.mock.calls.map(([, options]) =>
    typeof options?.body === "string" ? options.body : "",
  );
  const names = bodies.flatMap((body) =>
    JSON.parse(body).resourceSpans.flatMap(
      (group: { scopeSpans: { spans: { name: string }[] }[] }) =>
        group.scopeSpans.flatMap((scope) =>
          scope.spans.map(({ name }) => name),
        ),
    ),
  );
  return { text: bodies.join("\n").toLowerCase(), names };
}

const secrets = [
  keyBody,
  webhookSecret,
  installationToken,
  ingestionKey,
  queryValue,
  bodyMarker,
  oidcToken.split(".")[2],
  "per_page",
  "x-hub-signature",
];

const env = {
  QUANTILE_FACTORY_GITHUB_APP_ID: "4242",
  QUANTILE_FACTORY_GITHUB_APP_PRIVATE_KEY: privateKey,
  QUANTILE_FACTORY_GITHUB_WEBHOOK_SECRET: webhookSecret,
};

it("exports the GitHub webhook's spans without keys, tokens, headers or the body", async () => {
  const body = JSON.stringify({
    action: "requested",
    installation: { id: 9 },
    repository: {
      name: "factory",
      full_name: "quantile-co/factory",
      default_branch: "main",
      owner: { login: "quantile-co" },
    },
    sender: { login: "aj-welch", type: "User" },
    check_suite: { head_sha: sha },
    note: bodyMarker,
  });
  const request = new Request(
    `https://factory.example.test/api/github?probe=${queryValue}`,
    {
      method: "POST",
      body,
      headers: {
        "X-GitHub-Event": "check_suite",
        "X-Hub-Signature-256": `sha256=${createHmac("sha256", webhookSecret).update(body).digest("hex")}`,
      },
    },
  );
  const response = await serve(request, async () =>
    githubWebhook(request, env, github),
  );
  expect(response.status).toBe(200);
  const { text, names } = await exported(9);
  expect(names).toContain(
    "fetch POST https://api.github.com/repos/quantile-co/factory/check-runs",
  );
  expect(names.at(-1)).toBe("POST /api/github");
  expect(text).toContain('"http.route"');
  for (const secret of secrets)
    expect(text).not.toContain(secret.toLowerCase());
});

it("exports the Renovate marking route's spans without the OIDC token, keys or the body", async () => {
  const request = new Request(
    `https://factory.example.test/api/renovate?probe=${queryValue}`,
    {
      method: "POST",
      body: JSON.stringify({ commits: [sha] }),
      headers: { Authorization: `Bearer ${oidcToken}` },
    },
  );
  const response = await serve(request, async () =>
    markRenovateCommits(request, env, github),
  );
  expect(response.status).toBe(200);
  const { text, names } = await exported(14);
  expect(names[0]).toBe(
    "fetch GET https://token.actions.githubusercontent.com/.well-known/jwks",
  );
  expect(names.at(-1)).toBe("POST /api/renovate");
  for (const secret of secrets)
    expect(text).not.toContain(secret.toLowerCase());
});
