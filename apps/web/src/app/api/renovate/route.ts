import { renovateToken } from "@/features/renovate/server/renovate.ts";

// Namespace's egress resolver calls this with the endpoint key from Vault.
export async function GET(request: Request): Promise<Response> {
  return renovateToken(request, process.env);
}
