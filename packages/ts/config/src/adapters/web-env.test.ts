import { expect, it } from "vitest";
import {
  githubAppEnv,
  traceEverySpan,
  tracingEnv,
  webhookEnv,
} from "./web-env.ts";

const app = {
  QUANTILE_FACTORY_GITHUB_APP_ID: "4242",
  QUANTILE_FACTORY_GITHUB_APP_PRIVATE_KEY: "a PEM file",
};

it("reads the App's credentials only when both are set", () => {
  expect(githubAppEnv({ ...app, VERCEL: "1" })).toEqual({
    appId: "4242",
    privateKey: "a PEM file",
  });
  expect(
    githubAppEnv({ ...app, QUANTILE_FACTORY_GITHUB_APP_ID: "" }),
  ).toBeUndefined();
  expect(
    githubAppEnv({ QUANTILE_FACTORY_GITHUB_APP_ID: "4242" }),
  ).toBeUndefined();
});

it("needs the webhook secret as well for the webhook", () => {
  expect(webhookEnv(app)).toBeUndefined();
  expect(
    webhookEnv({ ...app, QUANTILE_FACTORY_GITHUB_WEBHOOK_SECRET: "" }),
  ).toBeUndefined();
  expect(
    webhookEnv({ ...app, QUANTILE_FACTORY_GITHUB_WEBHOOK_SECRET: "secret" }),
  ).toEqual({
    appId: "4242",
    privateKey: "a PEM file",
    webhookSecret: "secret",
  });
});

const endpoint = {
  NEXT_RUNTIME: "nodejs",
  OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "https://ingest.example.test",
};

it("turns tracing off without an endpoint or outside Next's Node.js runtime", () => {
  expect(tracingEnv({ NEXT_RUNTIME: "nodejs" })).toBeUndefined();
  expect(
    tracingEnv({ ...endpoint, OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "" }),
  ).toBeUndefined();
  expect(tracingEnv({ ...endpoint, NEXT_RUNTIME: "edge" })).toBeUndefined();
  expect(tracingEnv(endpoint)).toEqual({
    endpoint: "https://ingest.example.test",
    headers: "",
  });
  expect(
    tracingEnv({
      ...endpoint,
      OTEL_EXPORTER_OTLP_TRACES_HEADERS: "authorization=Bearer%20key",
    }),
  ).toMatchObject({ headers: "authorization=Bearer%20key" });
});

it("asks for every span unless the deployment already chose", () => {
  const unset: NodeJS.ProcessEnv = {};
  traceEverySpan(unset);
  expect(unset.NEXT_OTEL_VERBOSE).toBe("1");
  const chosen: NodeJS.ProcessEnv = { NEXT_OTEL_VERBOSE: "0" };
  traceEverySpan(chosen);
  expect(chosen.NEXT_OTEL_VERBOSE).toBe("0");
});
