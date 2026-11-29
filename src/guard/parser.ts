import { Parser } from "node-sql-parser";
import { GuardRejectError } from "../errors";
import { assertNoExecutableComments } from "./executable-comments";

export type StatementType =
  | "SELECT"
  | "EXPLAIN"
  | "SHOW"
  | "DESCRIBE"
  | "INSERT"
  | "UPDATE"
  | "DELETE"
  | "CREATE"
  | "ALTER"
  | "DROP"
  | "TRUNCATE"
  | "RENAME"
  | "REPLACE"
  | "LOAD"
  | "BEGIN"
  | "COMMIT"
  | "ROLLBACK"
  | "SET"
  | "USE"
  | "START"
  | "GRANT"
  | "REVOKE"
  | "UNKNOWN";

export interface ParseResult {
  type: StatementType;
  ast: any;
  sql: string;
}

export function parseSQL(sql: string): ParseResult {
  const normalized = sql.replace(/^\uFEFF/, "").trim();
  if (!normalized) {
    throw new GuardRejectError("PARSE_FAILED", "SQL is empty", sql);
  }

  assertNoExecutableComments(normalized);

  const parser = new Parser();

  try {
    const parsed = parser.astify(normalized, { database: "MySQL" }) as any;

    let ast = parsed;
    if (Array.isArray(parsed)) {
      if (parsed.length > 1) {
        throw new GuardRejectError(
          "REJECTED",
          "Multiple statements in a single query are not allowed",
          sql
        );
      }
      ast = parsed[0];
    }

    return {
      type: inferStatementType(ast),
      ast,
      sql: normalized,
    };
  } catch (err) {
    if (err instanceof GuardRejectError) {
      throw err;
    }
    const message = err instanceof Error ? err.message : String(err);
    throw new GuardRejectError("PARSE_FAILED", `Failed to parse SQL: ${message}`, sql);
  }
}

function inferStatementType(ast: any): StatementType {
  if (!ast || typeof ast !== "object") return "UNKNOWN";
  return normalizeType(ast.type);
}

function normalizeType(type: string | undefined): StatementType {
  if (!type) return "UNKNOWN";
  switch (type.toUpperCase()) {
    case "SELECT":
      return "SELECT";
    case "EXPLAIN":
      return "EXPLAIN";
    case "SHOW":
      return "SHOW";
    case "DESCRIBE":
    case "DESC":
      return "DESCRIBE";
    case "INSERT":
      return "INSERT";
    case "UPDATE":
      return "UPDATE";
    case "DELETE":
      return "DELETE";
    case "CREATE":
      return "CREATE";
    case "ALTER":
      return "ALTER";
    case "DROP":
      return "DROP";
    case "TRUNCATE":
      return "TRUNCATE";
    case "RENAME":
      return "RENAME";
    case "REPLACE":
      return "REPLACE";
    case "LOAD":
      return "LOAD";
    case "BEGIN":
      return "BEGIN";
    case "COMMIT":
      return "COMMIT";
    case "ROLLBACK":
      return "ROLLBACK";
    case "SET":
      return "SET";
    case "USE":
      return "USE";
    case "START":
      return "START";
    case "GRANT":
      return "GRANT";
    case "REVOKE":
      return "REVOKE";
    default:
      return "UNKNOWN";
  }
}
