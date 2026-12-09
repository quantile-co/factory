import { guardWebhook } from "./_lib/guard-webhook.ts";

export async function POST(request: Request): Promise<Response> {
  return guardWebhook(request, process.env);
}
