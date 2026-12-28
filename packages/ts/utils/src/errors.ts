// Errors Factory expects. An entry point turns `kind` into an HTTP status or
// an exit code, so a service never needs to know how it was called.

export type ErrorKind =
  /** The request or input is wrong; sending it again will not help. */
  | "invalid"
  /** The caller did not prove who it is. */
  | "unauthorized"
  /** The caller is known and may not do this. */
  | "forbidden"
  | "not-found"
  /** The work was understood and could not be done. */
  | "failed"
  /** Something Factory depends on, such as GitHub, failed or refused. */
  | "upstream";

export class AppError extends Error {
  readonly kind: ErrorKind;

  constructor(
    kind: ErrorKind,
    message: string,
    options?: Readonly<ErrorOptions>,
  ) {
    super(message, options);
    this.name = "AppError";
    this.kind = kind;
  }
}

/** `error`'s kind if it is an AppError. */
export function errorKind(error: unknown): ErrorKind | undefined {
  return error instanceof AppError ? error.kind : undefined;
}
