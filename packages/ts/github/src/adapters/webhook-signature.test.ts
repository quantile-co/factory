import { createHmac } from "node:crypto";
import { expect, it } from "vitest";
import { isSignedWebhook } from "./webhook-signature.ts";

const sign = (body: string, secret: string): string =>
  `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

it("accepts only the signature the webhook secret makes for exactly this body", () => {
  const body = '{"action":"requested"}';
  expect(isSignedWebhook(body, sign(body, "secret"), "secret")).toBe(true);
  expect(isSignedWebhook(body, sign(body, "other"), "secret")).toBe(false);
  expect(isSignedWebhook(`${body} `, sign(body, "secret"), "secret")).toBe(
    false,
  );
  expect(isSignedWebhook(body, "", "secret")).toBe(false);
  expect(isSignedWebhook(body, sign(body, "secret").slice(7), "secret")).toBe(
    false,
  );
});
