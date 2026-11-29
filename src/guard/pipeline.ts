import { GuardRejectError } from "../errors";
import { parseSQL, type StatementType } from "./parser";
import { checkAst } from "./ast-checks";
import { checkDatabaseAccess, type AllowedDatabases } from "./database-access";
import { isAllowedType } from "./statement-gate";
import { normalizeSql, rewriteLimitIfNeeded } from "./safety-rewriter";

export interface GuardPolicy {
  defaultLimit: number;
  maxLimit: number;
  allowedDatabases: AllowedDatabases;
}

export interface GuardResult {
  ok: true;
  sql: string;
  type: StatementType;
  limitApplied?: number;
}

export function runGuard(sql: string, policy: GuardPolicy): GuardResult {
  const parsed = parseSQL(sql);

  checkAst(sql, parsed.ast);
  checkDatabaseAccess(sql, parsed.ast, policy.allowedDatabases);

  if (!isAllowedType(parsed.type)) {
    throw new GuardRejectError(
      "REJECTED",
      `Statement type "${parsed.type}" is not allowed. Only SELECT, EXPLAIN, SHOW, and DESCRIBE are permitted.`,
      sql
    );
  }

  if (parsed.type === "SELECT") {
    const rewritten = rewriteLimitIfNeeded(sql, parsed.ast, policy);
    return {
      ok: true,
      sql: rewritten.sql,
      type: parsed.type,
      limitApplied: rewritten.limitApplied,
    };
  }

  return {
    ok: true,
    sql: normalizeSql(sql),
    type: parsed.type,
  };
}
