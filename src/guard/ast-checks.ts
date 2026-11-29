import { GuardRejectError } from "../errors";

const FORBIDDEN_INTO_KEYWORDS = ["OUTFILE", "DUMPFILE"];

// Side-effecting, DoS, or filesystem/exec vectors. Matched case-insensitively
// against the function node's name.
const FORBIDDEN_FUNCTIONS = [
  "sleep",
  "benchmark",
  "load_file",
  "sys_exec",
  "sys_eval",
  "get_lock",
  "release_lock",
  "release_all_locks",
  "is_free_lock",
  "is_used_lock",
  "master_pos_wait",
  "source_pos_wait",
  "wait_for_executed_gtid_set",
];

/**
 * AST-based policy checks. Executable comments are rejected before parsing;
 * comments or whitespace cannot split a forbidden clause because the check
 * runs on the parsed structure. The walk reaches subqueries, CTEs and the
 * statement wrapped by EXPLAIN.
 */
export function checkAst(sql: string, ast: any): void {
  if (!ast) return;
  walk(sql, ast);
}

function walk(sql: string, node: any): void {
  if (node === null || typeof node !== "object") return;

  if (Array.isArray(node)) {
    for (const item of node) walk(sql, item);
    return;
  }

  if (node.type === "select") {
    checkIntoClause(sql, node.into);
    checkLockingRead(sql, node.locking_read);
  }

  if (node.type === "function") {
    checkFunctionCall(sql, node);
  }

  for (const value of Object.values(node)) {
    walk(sql, value);
  }
}

function checkIntoClause(sql: string, into: any): void {
  const keyword = into?.keyword;
  if (typeof keyword !== "string") return;
  const upper = keyword.toUpperCase();
  if (FORBIDDEN_INTO_KEYWORDS.includes(upper)) {
    throw new GuardRejectError(
      "REJECTED",
      `Forbidden operation detected: SELECT ... INTO ${upper}`,
      sql
    );
  }
}

function checkLockingRead(sql: string, lockingRead: any): void {
  if (typeof lockingRead !== "string" || lockingRead.length === 0) return;
  throw new GuardRejectError(
    "REJECTED",
    `Forbidden operation detected: SELECT ... ${lockingRead.toUpperCase()}`,
    sql
  );
}

function checkFunctionCall(sql: string, node: any): void {
  const parts = node.name?.name;
  if (!Array.isArray(parts)) return;
  const name = parts.map((p: any) => p?.value ?? "").join("");
  if (FORBIDDEN_FUNCTIONS.includes(name.toLowerCase())) {
    throw new GuardRejectError("REJECTED", `Forbidden function detected: "${name}"`, sql);
  }
}
