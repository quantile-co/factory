import { renovateToken } from "./_lib/renovate-token.ts";

export function GET(request: Request) {
  return renovateToken(request, process.env);
}
