import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerGateway } from "./gateway.ts";
import { registerLatest, resolveLatestParent } from "./latest.ts";

type Alias = Parameters<ExtensionAPI["registerVirtualModel"]>[0];
type RouteRequest = Parameters<Alias["route"]>[0];
type PhysicalModel = NonNullable<RouteRequest["previous"]>["model"];

function model(provider: string, id: string): PhysicalModel {
  return {
    provider,
    id,
    api:
      provider === "openai-codex"
        ? "openai-codex-responses"
        : "openai-responses",
  } as PhysicalModel;
}

function setup(models: PhysicalModel[]) {
  const registerVirtualModel = vi.fn<ExtensionAPI["registerVirtualModel"]>();
  registerLatest({
    registerVirtualModel,
    on: vi.fn(),
  } as unknown as ExtensionAPI);
  const ctx = {
    modelRegistry: { getAvailable: () => models },
  } as unknown as ExtensionContext;

  return (provider: string, id = "gpt-6-sol-latest") => {
    const alias = registerVirtualModel.mock.calls
      .map(([definition]) => definition)
      .find(
        (definition) =>
          definition.provider === provider && definition.id === id,
      );
    if (!alias) throw new Error(`Missing alias: ${provider}/${id}`);
    return (request: Partial<RouteRequest> = {}) =>
      alias.route(
        {
          reason: "user",
          thinkingLevel: "high",
          messages: [],
          ...request,
        } as RouteRequest,
        ctx,
      );
  };
}

const codex = "openai-codex";
const langfuse = "langfuse-openai";

beforeEach(() =>
  vi.stubEnv("QUANTILE_AI_GATEWAY_ENDPOINT", "http://ai-gateway.test.ts.net"),
);
afterEach(() => vi.unstubAllEnvs());

it("registers only provider-specific aliases, even without the Gateway endpoint", () => {
  vi.stubEnv("QUANTILE_AI_GATEWAY_ENDPOINT", undefined);
  const registerVirtualModel = vi.fn<ExtensionAPI["registerVirtualModel"]>();
  const registerProvider = vi.fn();
  const api = {
    registerProvider,
    registerVirtualModel,
    on: vi.fn(),
  } as unknown as ExtensionAPI;
  registerGateway(api);
  registerLatest(api);
  expect(registerProvider.mock.calls.map(([name]) => name)).toEqual([langfuse]);
  const aliases = registerVirtualModel.mock.calls.map(
    ([alias]) => `${alias.provider}/${alias.id}`,
  );
  expect(aliases.sort()).toEqual(
    [codex, langfuse, "quantile-openai"]
      .flatMap((provider) =>
        ["sol", "astra", "luna"].map(
          (family) => `${provider}/gpt-6-${family}-latest`,
        ),
      )
      .sort(),
  );
});

it("shows the gateway selection separately from trace status", () => {
  vi.stubEnv("PI_OFFLINE", "1");
  type Handler = (event: unknown, ctx: ExtensionContext) => void;
  const on = vi.fn<(event: string, handler: Handler) => void>();
  registerLatest({
    registerVirtualModel: vi.fn(),
    on,
  } as unknown as ExtensionAPI);
  const setStatus = vi.fn();
  const ctx = {
    hasUI: true,
    model: model(langfuse, "gpt-6-sol-latest"),
    ui: { setStatus },
  } as unknown as ExtensionContext;
  function emit(event: string, payload: unknown) {
    for (const [name, handler] of on.mock.calls) {
      if (name === event) handler(payload, ctx);
    }
  }

  emit("session_start", {});
  for (const stopReason of ["error", "stop"]) {
    emit("message_end", {
      message: { role: "assistant", provider: langfuse, stopReason },
    });
  }
  emit("model_select", {
    source: "set",
    model: model(codex, "gpt-6-sol-latest"),
  });
  emit("model_select", {
    source: "restore",
    model: model("quantile-openai", "openai:gpt-6.2-sol"),
  });
  expect(setStatus.mock.calls).toEqual([
    ["factory-gateway", "Gateway: Langfuse"],
    ["factory-gateway", "Gateway: error"],
    ["factory-gateway", "Gateway: Langfuse"],
    ["factory-gateway", undefined],
    ["factory-gateway", "Gateway: Quantile"],
  ]);
});

it("resolves child inheritance only within the selected provider", () => {
  const gatewaySol = model(langfuse, "openai:gpt-6.2-sol");
  const codexSol = model(codex, "gpt-6.4-sol");
  const models = [codexSol, model(langfuse, "openai:gpt-6.1-sol"), gatewaySol];
  const parent = {
    provider: langfuse,
    api: "pi-virtual",
    id: "gpt-6-sol-latest",
  };
  expect(resolveLatestParent(parent, models)).toBe(gatewaySol);
  expect(resolveLatestParent(parent, [codexSol])).toBe(parent);
});

it("fails with an actionable error when the Gateway endpoint is missing", () => {
  vi.stubEnv("QUANTILE_AI_GATEWAY_ENDPOINT", undefined);
  const codexSol = model(codex, "gpt-6.2-sol");
  const route = setup([codexSol]);
  expect(() => route("quantile-openai")()).toThrow(
    "QUANTILE_AI_GATEWAY_ENDPOINT is not set",
  );
  expect(route(codex)()).toMatchObject({ model: codexSol });
});

it("resolves both providers independently and compares minors numerically", () => {
  const codexSol = model(codex, "gpt-6.20-sol");
  const gatewaySol = model(langfuse, "openai:gpt-6.10-sol");
  const gatewayLuna = model(langfuse, "openai:gpt-6-luna");
  const gatewayAstra = model(langfuse, "openai:gpt-6.2-astra");
  const route = setup([
    codexSol,
    gatewaySol,
    gatewayLuna,
    gatewayAstra,
    model(langfuse, "openai:gpt-6.2-sol"),
    model(langfuse, "openai:gpt-6.99-sol-preview"),
  ]);
  expect(route(codex)()).toEqual({ model: codexSol, thinkingLevel: "high" });
  expect(route(langfuse)()).toEqual({
    model: gatewaySol,
    thinkingLevel: "high",
  });
  expect(route(langfuse, "gpt-6-luna-latest")()).toMatchObject({
    model: gatewayLuna,
  });
  expect(route(langfuse, "gpt-6-astra-latest")()).toMatchObject({
    model: gatewayAstra,
  });
});

it("keeps same-provider continuations sticky and ignores a retry from another provider", () => {
  const previous = model(langfuse, "openai:gpt-6-sol");
  const newest = model(langfuse, "openai:gpt-6.2-sol");
  const route = setup([previous, newest])(langfuse);
  expect(
    route({
      reason: "continuation",
      previous: { model: previous, thinkingLevel: "low" },
    }),
  ).toEqual({ model: previous, thinkingLevel: "low" });
  expect(
    route({
      reason: "retry",
      failed: {
        model: model(codex, "gpt-6.3-sol"),
        thinkingLevel: "low",
      } as RouteRequest["failed"],
    }),
  ).toEqual({ model: newest, thinkingLevel: "high" });
});

it("fails rather than falling back to Codex when no Langfuse model qualifies", () => {
  const route = setup([model(codex, "gpt-6.2-sol")])(langfuse);
  expect(() => route()).toThrow("No GPT-6 Sol available on langfuse-openai");
});
