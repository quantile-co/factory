import { renovateToken } from "./_lib/renovate-token.ts";

export async function GET(request: Request): Promise<Response> {
  return renovateToken(request, process.env);
}
