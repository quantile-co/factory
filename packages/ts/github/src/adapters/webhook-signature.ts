// GitHub signs each webhook delivery's body with the App's webhook secret.
import { createHmac, timingSafeEqual } from "node:crypto";

/** Whether `signature`, GitHub's X-Hub-Signature-256, is `secret`'s for `body`. */
export function isSignedWebhook(
  body: string,
  signature: string,
  secret: string,
): boolean {
  const expected = Buffer.from(
    `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
  );
  const actual = Buffer.from(signature);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
