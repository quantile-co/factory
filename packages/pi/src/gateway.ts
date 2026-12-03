import { openAIResponsesApi } from "@earendil-works/pi-ai/compat";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import models from "./langfuse-models.json";
import { gatewayFetch, gatewayOrigin } from "./private-fetch.ts";

export const langfuseProvider = "langfuse-openai";
export const quantileProvider = "quantile-openai";
export const langfusePrefix = "openai:";
export const gatewayAuth = "tailnet";
export { gatewayOrigin };

const hostedUrl = "https://gateway.us.cloud.langfuse.com/openai/v1";
export const gatewayBaseUrl = () => {
  const origin = gatewayOrigin();
  return origin === undefined ? undefined : `${origin}/openai/v1`;
};
export const isBundledGatewayModel = (model: {
  id: string;
  provider: string;
  api: string;
  baseUrl: string;
}) =>
  ((model.provider === quantileProvider &&
    model.baseUrl === gatewayBaseUrl()) ||
    (model.provider === langfuseProvider && model.baseUrl === hostedUrl)) &&
  model.api === "openai-responses" &&
  models.some(({ id }) => id === model.id);

export const hostedFetch: typeof fetch = (input, init) => {
  const req = new Request(input, init);
  if (req.method !== "POST" || req.url !== `${hostedUrl}/responses`)
    throw new Error("Unexpected hosted inference request");
  return fetch(req, { redirect: "error" });
};

export function registerGateway(api: ExtensionAPI) {
  for (const provider of [langfuseProvider, quantileProvider]) {
    const privateRoute = provider === quantileProvider;
    const baseUrl = privateRoute ? gatewayBaseUrl() : hostedUrl;
    if (baseUrl === undefined) continue;
    api.registerProvider(provider, {
      name: privateRoute ? "Quantile" : "Langfuse",
      baseUrl,
      api: "openai-responses",
      apiKey: privateRoute ? gatewayAuth : "$LANGFUSE_GATEWAY_KEY",
      streamSimple: (model, context, options) => {
        const apiKey = privateRoute
          ? gatewayAuth
          : process.env.LANGFUSE_GATEWAY_KEY?.trim();
        if (
          apiKey === undefined ||
          apiKey === "" ||
          (!privateRoute && apiKey === gatewayAuth)
        )
          throw new Error("LANGFUSE_GATEWAY_KEY required for hosted inference");
        return openAIResponsesApi().streamSimple(
          { ...model, api: "openai-responses", baseUrl },
          context,
          {
            ...options,
            headers: {
              ...options?.headers,
              ...(options?.sessionId !== undefined && options.sessionId !== ""
                ? { "langfuse-session-id": options.sessionId }
                : {}),
            },
            fetch: privateRoute ? gatewayFetch : hostedFetch,
            apiKey,
          },
        );
      },
      models: models.map((model) => ({
        ...model,
        reasoning: true,
        input: ["text", "image"],
      })),
    });
  }
}
