import { openAIResponsesApi } from "@earendil-works/pi-ai/compat";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import models from "./langfuse-models.json";
import { gatewayFetch, gatewayOrigin } from "./private-fetch.ts";

export const langfuseProvider = "langfuse-openai";
export const langfusePrefix = "openai:";
// The SDK requires a configured provider. This literal is not a credential
// and gatewayFetch never forwards Authorization.
export const gatewayAuth = "tailnet";
export { gatewayOrigin };
export const gatewayBaseUrl = () => {
  const origin = gatewayOrigin();
  return origin && `${origin}/openai/v1`;
};
export const isBundledGatewayModel = (model: {
  id: string;
  provider: string;
  api: string;
  baseUrl: string;
}) =>
  model.provider === langfuseProvider &&
  model.api === "openai-responses" &&
  model.baseUrl === gatewayBaseUrl() &&
  models.some(({ id }) => id === model.id);

export function registerGateway(api: ExtensionAPI) {
  const baseUrl = gatewayBaseUrl();
  if (!baseUrl) return;

  api.registerProvider(langfuseProvider, {
    name: "Langfuse AI Gateway (OpenAI)",
    baseUrl,
    api: "openai-responses",
    apiKey: gatewayAuth,
    streamSimple: (model, context, options) =>
      openAIResponsesApi().streamSimple(
        { ...model, api: "openai-responses" },
        context,
        {
          ...options,
          fetch: gatewayFetch,
          apiKey: gatewayAuth,
        },
      ),
    // Estimates are a snapshot of Pi's OpenAI Codex catalog, not gateway charges.
    // https://pi.dev/api/models/providers/openai-codex
    models: models.map((model) => ({
      ...model,
      reasoning: true,
      input: ["text", "image"],
    })),
  });
}
