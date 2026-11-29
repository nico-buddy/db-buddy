import { GuardRejectError } from "../errors";

export type AllowedDatabases = "*" | string[];

/**
 * Reject any table reference that names a database outside the allow-list.
 * Unqualified references resolve to the connection's default database, which
 * is validated when the command resolves its target database.
 */
export function checkDatabaseAccess(
  sql: string,
  ast: any,
  allowed: AllowedDatabases
): void {
  if (allowed === "*") return;

  const allowedSet = new Set(allowed);

  walk(ast, (db) => {
    if (!allowedSet.has(db)) {
      const list = allowed.length > 0 ? allowed.join(", ") : "(none)";
      throw new GuardRejectError(
        "REJECTED",
        `Database "${db}" is not allowed. Allowed databases: ${list}`,
        sql
      );
    }
  });
}

function walk(node: any, onDatabase: (db: string) => void): void {
  if (node === null || typeof node !== "object") return;

  if (Array.isArray(node)) {
    for (const item of node) walk(item, onDatabase);
    return;
  }

  if (typeof node.db === "string" && node.db.length > 0) {
    onDatabase(node.db);
  }

  for (const value of Object.values(node)) {
    walk(value, onDatabase);
  }
}
