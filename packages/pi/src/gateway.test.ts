import { normalizeContext } from "@earendil-works/pi-ai";
import type {
  ExtensionAPI,
  ProviderConfig,
} from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";
import { hostedFetch, registerGateway } from "./gateway.ts";
import { gatewayFetch } from "./private-fetch.ts";

const setup = () => {
  const registerProvider =
    vi.fn<(name: string, config: ProviderConfig) => void>();
  registerGateway({ registerProvider } as unknown as ExtensionAPI);
  return registerProvider;
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("refuses other destinations and never forwards SDK credentials", async () => {
  const origin = "http://ai-gateway.test.ts.net";
  vi.stubEnv("QUANTILE_AI_GATEWAY_ENDPOINT", origin);
  const send = vi.fn(async () => new Response("ok"));
  vi.stubGlobal("fetch", send);
  await expect(
    gatewayFetch("https://example.org/openai/v1/responses", { method: "POST" }),
  ).rejects.toThrow("Unexpected private");
  expect(send).not.toHaveBeenCalled();
  await gatewayFetch(origin + "/openai/v1/responses", {
    method: "POST",
    headers: { Authorization: "Bearer synthetic", Cookie: "synthetic" },
  });
  expect(send).toHaveBeenCalledWith(
    expect.any(Request),
    expect.objectContaining({
      redirect: "error",
      dispatcher: expect.anything(),
      headers: new Headers(),
    }),
  );
});

it("never consults native credentials or sends when the hosted key is missing", () => {
  vi.stubEnv("LANGFUSE_GATEWAY_KEY", undefined);
  vi.stubEnv("OPENAI_API_KEY", "native-fixture");
  const send = vi.fn();
  vi.stubGlobal("fetch", send);
  const stream = setup().mock.calls.find(
    ([name]) => name === "langfuse-openai",
  )?.[1].streamSimple;
  if (!stream) throw new Error("Missing hosted route");
  expect(() =>
    stream(
      {} as Parameters<typeof stream>[0],
      normalizeContext({ messages: [] }),
    ),
  ).toThrow("LANGFUSE_GATEWAY_KEY");
  expect(send).not.toHaveBeenCalled();
});

it("requires explicit user-key forwarding and refuses a missing key", async () => {
  const origin = "http://ai-gateway.test.ts.net";
  vi.stubEnv("QUANTILE_AI_GATEWAY_ENDPOINT", origin);
  vi.stubEnv("QUANTILE_AI_GATEWAY_AUTH", "user");
  vi.stubEnv("LANGFUSE_GATEWAY_KEY", undefined);
  const send = vi.fn(
    async (_req: Request, _opts: RequestInit) => new Response(),
  );
  vi.stubGlobal("fetch", send);
  const post = () =>
    gatewayFetch(`${origin}/openai/v1/responses`, { method: "POST" });
  await expect(post()).rejects.toThrow("LANGFUSE_GATEWAY_KEY");
  expect(send).not.toHaveBeenCalled();
  vi.stubEnv("LANGFUSE_GATEWAY_KEY", "fixture");
  await post();
  const headers = new Headers(send.mock.calls[0]?.[1].headers);
  expect(headers.get("x-quantile-gateway-auth")).toBe("user");
  expect(headers.get("authorization")).toBe("Bearer fixture");
  expect(() =>
    hostedFetch(`${origin}/openai/v1/responses`, { method: "POST" }),
  ).toThrow("Unexpected hosted");
});

it("registers physical models against the private Gateway", () => {
  vi.stubEnv("QUANTILE_AI_GATEWAY_ENDPOINT", "http://ai-gateway.test.ts.net");
  const registerProvider = setup();
  expect(registerProvider.mock.calls[0]).toEqual([
    "langfuse-openai",
    expect.objectContaining({
      baseUrl: "https://gateway.us.cloud.langfuse.com/openai/v1",
      apiKey: "$LANGFUSE_GATEWAY_KEY",
    }),
  ]);
  const registration = registerProvider.mock.calls.at(1);
  if (!registration) throw new Error("Missing Gateway registration");
  const [provider, config] = registration;
  expect(provider).toBe("quantile-openai");
  expect(config).toMatchObject({
    baseUrl: "http://ai-gateway.test.ts.net/openai/v1",
    apiKey: "tailnet",
    api: "openai-responses",
  });
  expect(config.models?.length).toBeGreaterThan(0);
  for (const model of config.models ?? []) {
    expect(model.id).toMatch(/^openai:.+/);
    for (const price of [model.cost.input, model.cost.output]) {
      expect(Number.isFinite(price)).toBe(true);
      expect(price).toBeGreaterThan(0);
    }
  }
});
