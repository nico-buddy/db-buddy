import { UsageError } from "../errors";
import { runGuard } from "../guard/pipeline";
import type { CommandContext, CommandResult } from "./types";

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_$]*$/;

export interface DescribeTarget {
  table: string;
  database: string | null;
}

/** Accept `table` or `database.table`, and keep `--db` and the prefix consistent. */
export function resolveDescribeTarget(raw: string, flagDatabase?: string): DescribeTarget {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new UsageError("Missing table name for describe");
  }

  const parts = trimmed.split(".");
  if (parts.length > 2) {
    throw new UsageError(`Invalid table target "${raw}": expected table or database.table`);
  }

  const database = parts.length === 2 ? parts[0] : null;
  const table = parts.length === 2 ? parts[1] : parts[0];

  if (!IDENTIFIER.test(table) || table.length > 64) {
    throw new UsageError(
      `Invalid table name "${table}": only letters, digits, underscores and $ are allowed`
    );
  }
  if (database !== null && (!IDENTIFIER.test(database) || database.length > 64)) {
    throw new UsageError(
      `Invalid database name "${database}": only letters, digits, underscores and $ are allowed`
    );
  }
  if (flagDatabase && database && flagDatabase !== database) {
    throw new UsageError(
      `Conflicting databases: --db ${flagDatabase} but target is ${database}.${table}`
    );
  }

  return { table, database: flagDatabase ?? database };
}

export async function runDescribeCommand(
  ctx: CommandContext,
  target: DescribeTarget
): Promise<CommandResult> {
  if (!ctx.database) {
    throw new UsageError("No database selected. Use --db, database.table, or set defaultDatabase.");
  }

  const sql = `DESCRIBE \`${target.table}\``;
  const guard = runGuard(sql, {
    defaultLimit: ctx.config.guard.defaultLimit,
    maxLimit: ctx.config.guard.maxLimit,
    allowedDatabases: ctx.config.profile.allowedDatabases,
  });

  const result = await ctx.db.query(guard.sql, {
    timeoutMs: ctx.config.guard.queryTimeoutMs,
  });

  return {
    sql: guard.sql,
    columns: result.columns,
    rows: result.rows,
    rowCount: result.rows.length,
  };
}
