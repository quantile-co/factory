import type {
  ExtensionAPI,
  ProviderConfig,
} from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";
import { registerGateway } from "./gateway.ts";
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

it("registers physical models against the private Gateway", () => {
  vi.stubEnv("QUANTILE_AI_GATEWAY_ENDPOINT", "http://ai-gateway.test.ts.net");
  const registerProvider = setup();
  expect(registerProvider).toHaveBeenCalledOnce();
  const registration = registerProvider.mock.calls[0];
  if (!registration) throw new Error("Missing Gateway registration");
  const [provider, config] = registration;
  expect(provider).toBe("langfuse-openai");
  expect(config).toMatchObject({
    baseUrl: "http://ai-gateway.test.ts.net/openai/v1",
    apiKey: "tailnet",
    api: "openai-responses",
  });
  expect(config.models).toHaveLength(10);
  expect(
    config.models?.every(
      (model) => model.id.startsWith("openai:") && model.cost.input > 0,
    ),
  ).toBe(true);
  expect(
    config.models?.find((model) => model.id === "openai:gpt-6.2-sol")?.cost,
  ).toEqual({
    input: 2,
    output: 10,
    cacheRead: 0.1,
    cacheWrite: 2.5,
    tiers: [
      {
        inputTokensAbove: 272000,
        input: 4,
        output: 15,
        cacheRead: 0.2,
        cacheWrite: 5,
      },
    ],
  });
});

it("leaves the virtual-only provider selectable when the endpoint is missing", () => {
  vi.stubEnv("QUANTILE_AI_GATEWAY_ENDPOINT", undefined);
  expect(setup()).not.toHaveBeenCalled();
});
