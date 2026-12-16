import { guardWebhook } from "./_lib/guard-webhook.ts";

export function POST(request: Request) {
  return guardWebhook(request, process.env);
}
