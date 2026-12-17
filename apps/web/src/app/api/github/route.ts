import { githubWebhook } from "@/features/github/server/github.ts";

// The quantile-factory GitHub App's webhook.
export async function POST(request: Request): Promise<Response> {
  return githubWebhook(request, process.env);
}
