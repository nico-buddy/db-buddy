import { Parser } from "node-sql-parser";
import { GuardRejectError } from "../errors";

export interface LimitPolicy {
  defaultLimit: number;
  maxLimit: number;
}

export interface LimitRewrite {
  sql: string;
  limitApplied: number;
}

interface LimitValue {
  type?: string;
  value?: unknown;
}

interface LimitNode {
  seperator?: string;
  separator?: string;
  value?: LimitValue[];
}

const parser = new Parser();

/** Trim and drop trailing statement terminators without touching the query body. */
export function normalizeSql(sql: string): string {
  let normalized = sql.replace(/^\uFEFF/, "").trim();
  while (normalized.endsWith(";")) {
    normalized = normalized.slice(0, -1).trimEnd();
  }
  return normalized;
}

/**
 * Apply the row cap to a parsed SELECT.
 *
 * The AST must be the single statement returned by parseSQL, so UNION chains
 * (`_next`) and trailing semicolons are already normalized. LIMIT is only
 * serialized back through the parser when the existing value must change;
 * otherwise the original text (including optimizer hints) is preserved.
 */
export function rewriteLimitIfNeeded(
  sql: string,
  ast: any,
  policy: LimitPolicy
): LimitRewrite {
  const normalized = normalizeSql(sql);
  const tail = findLimitTail(ast);
  if (!tail) {
    throw new GuardRejectError("REJECTED", "Unable to locate the statement for LIMIT rewriting", sql);
  }

  if (!tail.limit) {
    if (hasTrailingComment(normalized)) {
      assertHintSafeToRewrite(normalized, sql, policy.maxLimit);
      tail.limit = { seperator: "", value: [{ type: "number", value: policy.defaultLimit }] };
      return { sql: serialize(ast, sql), limitApplied: policy.defaultLimit };
    }
    return {
      sql: `${normalized} LIMIT ${policy.defaultLimit}`,
      limitApplied: policy.defaultLimit,
    };
  }

  const slot = countSlot(tail.limit as LimitNode, sql);
  const item = tail.limit.value?.[slot];
  if (!item || item.type !== "number" || typeof item.value !== "number") {
    throw new GuardRejectError(
      "REJECTED",
      "Unsupported LIMIT expression: only numeric LIMIT values are allowed",
      sql
    );
  }

  const count = item.value;
  if (count > policy.maxLimit) {
    assertHintSafeToRewrite(normalized, sql, policy.maxLimit);
    item.value = policy.maxLimit;
    return { sql: serialize(ast, sql), limitApplied: policy.maxLimit };
  }

  return { sql: normalized, limitApplied: count };
}

function findLimitTail(ast: any): any {
  let node = ast;
  while (node && node._next) {
    node = node._next;
  }
  return node;
}

function countSlot(limit: LimitNode, sql: string): number {
  const separator = String(limit.seperator ?? limit.separator ?? "").toLowerCase();
  if (separator === "") return 0;
  // LIMIT offset, count — the row count is the second value.
  if (separator === ",") return 1;
  // LIMIT count OFFSET offset — the row count is the first value.
  if (separator === "offset") return 0;
  throw new GuardRejectError(
    "REJECTED",
    `Unsupported LIMIT form: "${separator}"`,
    sql
  );
}

function hasTrailingComment(sql: string): boolean {
  return /(?:\/\*[\s\S]*?\*\/|--[^\n]*|#[^\n]*)\s*$/.test(sql);
}

/**
 * node-sql-parser's sqlify drops optimizer hints. Rewriting through the AST
 * would silently change the execution plan, so reject instead of guessing.
 */
function assertHintSafeToRewrite(normalized: string, sql: string, maxLimit: number): void {
  if (!/\/\*\+/.test(normalized)) return;
  throw new GuardRejectError(
    "REJECTED",
    `Optimizer hints (/*+ ... */) cannot be preserved when dbb rewrites LIMIT. ` +
      `Add an explicit LIMIT <= ${maxLimit} or remove the hint.`,
    sql
  );
}

function serialize(ast: any, originalSql: string): string {
  try {
    return parser.sqlify(ast, { database: "MySQL" });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new GuardRejectError(
      "REJECTED",
      `Unable to rewrite LIMIT safely: ${message}`,
      originalSql
    );
  }
}
