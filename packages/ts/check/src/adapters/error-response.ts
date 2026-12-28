// Turns what a route caught into its HTTP response. An AppError's kind
// picks the status; anything else is rethrown for Next to report. Private
// to check's three routes.
import { AppError, type ErrorKind } from "@quantile-co/factory-utils/errors.ts";

const statuses: Readonly<Record<ErrorKind, number>> = {
  invalid: 400,
  unauthorized: 401,
  forbidden: 403,
  "not-found": 404,
  failed: 422,
  upstream: 502,
};

/** The status and message a caught error answers with. */
export interface ErrorReply {
  readonly status: number;
  readonly message: string;
}

/**
 * The reply for an AppError; any other error is rethrown. In these routes
 * the only upstream is GitHub: its failure is logged by step and status and
 * answers with neither, so no token, header or body reaches logs, spans or
 * the caller.
 */
export function errorReply(
  error: unknown,
  log: (message: string) => void,
): ErrorReply {
  if (!(error instanceof AppError)) throw error;
  if (error.kind !== "upstream")
    return { status: statuses[error.kind], message: error.message };
  log(error.message);
  return { status: statuses.upstream, message: "GitHub request failed" };
}

const noStore = { "Cache-Control": "no-store" };

/** A plain-text response no cache may keep. */
export function plain(status: number, text: string): Response {
  return new Response(`${text}\n`, { status, headers: noStore });
}

/** A JSON response no cache may keep. */
export function json(status: number, body: object): Response {
  return Response.json(body, { status, headers: noStore });
}
