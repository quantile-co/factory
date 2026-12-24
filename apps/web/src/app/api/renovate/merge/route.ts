import { mergeRenovateBatch } from "@/features/renovate/server/renovateHandler.ts";

// Renovate's workflow on main has the app fast-forward main to a checked batch.
export async function POST(request: Request): Promise<Response> {
  return mergeRenovateBatch(request, process.env);
}
