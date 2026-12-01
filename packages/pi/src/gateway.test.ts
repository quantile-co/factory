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
  expect(config.models?.length).toBeGreaterThan(0);
  for (const model of config.models ?? []) {
    expect(model.id).toMatch(/^openai:.+/);
    for (const price of [model.cost.input, model.cost.output]) {
      expect(Number.isFinite(price)).toBe(true);
      expect(price).toBeGreaterThan(0);
    }
  }
});
