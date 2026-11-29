import { UsageError } from "../errors";
import { runGuard } from "../guard/pipeline";
import type { CommandContext, CommandResult } from "./types";

export async function runTablesCommand(ctx: CommandContext): Promise<CommandResult> {
  if (!ctx.database) {
    throw new UsageError("No database selected. Use --db or set defaultDatabase in the profile.");
  }

  const guard = runGuard("SHOW TABLES", {
    defaultLimit: ctx.config.guard.defaultLimit,
    maxLimit: ctx.config.guard.maxLimit,
    allowedDatabases: ctx.config.profile.allowedDatabases,
  });

  const result = await ctx.db.query(guard.sql, {
    timeoutMs: ctx.config.guard.queryTimeoutMs,
  });

  const rows = result.rows.map((row) => ({
    table: String(Object.values(row)[0] ?? ""),
  }));

  return {
    sql: guard.sql,
    columns: [{ name: "table", type: "VARCHAR" }],
    rows,
    rowCount: rows.length,
  };
}
