import { githubWebhook } from "@/features/github/server/githubHandler.ts";

// The quantile-factory GitHub App's webhook.
export async function POST(request: Request): Promise<Response> {
  return githubWebhook(request, process.env);
}
