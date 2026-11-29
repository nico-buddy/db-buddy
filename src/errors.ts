export type ErrorCode =
  | "REJECTED"
  | "PARSE_FAILED"
  | "TIMEOUT"
  | "CONNECTION"
  | "DB"
  | "CONFIG"
  | "USAGE"
  | "UNKNOWN";

export class GuardRejectError extends Error {
  constructor(
    public readonly code: "REJECTED" | "PARSE_FAILED",
    message: string,
    public readonly sql: string
  ) {
    super(message);
    this.name = "GuardRejectError";
  }
}

export class QueryTimeoutError extends Error {
  constructor(public readonly sql: string) {
    super("Query timed out");
    this.name = "QueryTimeoutError";
  }
}

export class AcquireTimeoutError extends Error {
  constructor(public readonly timeoutMs: number) {
    super(`Timed out waiting for a MySQL connection from the pool after ${timeoutMs}ms`);
    this.name = "AcquireTimeoutError";
  }
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

/** mysql2 sometimes rejects with an object that has only a `code`. */
export function describeError(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === "object") {
    const value = err as {
      code?: unknown;
      sqlMessage?: unknown;
      message?: unknown;
    };
    if (typeof value.sqlMessage === "string" && value.sqlMessage) return value.sqlMessage;
    if (typeof value.message === "string" && value.message) return value.message;
    if (typeof value.code === "string" && value.code) return value.code;
  }
  return String(err);
}
