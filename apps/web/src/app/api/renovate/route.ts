import { markRenovateCommits } from "@/features/renovate/server/renovateHandler.ts";

// Renovate's workflow on main marks the commits it made, with its OIDC token.
export async function POST(request: Request): Promise<Response> {
  return markRenovateCommits(request, process.env);
}
