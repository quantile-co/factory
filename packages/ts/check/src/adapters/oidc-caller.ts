// Who calls a Renovate route: the job proves it with its GitHub Actions
// OIDC token, so the route needs no shared secret.
import { verifyActionsToken } from "@quantile-co/factory-github/adapters/oidc-verifier.ts";
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import { audience, renovateRepository } from "../types/renovate-contract.ts";

const bearer = /^Bearer (?<token>\S+)$/u;

/**
 * The repository, `owner/name`, whose Renovate workflow sent `request`.
 * Only renovate.yaml on main of a quantile-co repository gets through: any
 * other token is unauthorized, and a workflow on any other branch, or any
 * other workflow, is forbidden.
 */
export async function renovateCaller(
  request: Request,
  fetcher: typeof fetch,
  now: number,
): Promise<string> {
  const token = bearer.exec(request.headers.get("authorization") ?? "")?.groups
    ?.token;
  const claims =
    token === undefined
      ? undefined
      : await verifyActionsToken(token, audience, fetcher, now);
  if (claims === undefined) throw new AppError("unauthorized", "Invalid token");
  const repository = renovateRepository(claims);
  if (repository === undefined)
    throw new AppError(
      "forbidden",
      "Only renovate.yaml on main of a quantile-co repository",
    );
  return repository;
}

/** The request's JSON body, which each route then checks. */
export async function jsonBody(request: Request): Promise<unknown> {
  try {
    const body: unknown = await request.json();
    return body;
  } catch (error) {
    throw new AppError("invalid", "Expected JSON", { cause: error });
  }
}
