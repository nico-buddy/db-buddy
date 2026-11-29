import { runGuard } from "../guard/pipeline";
import type { CommandContext, CommandResult } from "./types";

export async function runDbsCommand(ctx: CommandContext): Promise<CommandResult> {
  const guard = runGuard("SHOW DATABASES", {
    defaultLimit: ctx.config.guard.defaultLimit,
    maxLimit: ctx.config.guard.maxLimit,
    allowedDatabases: ctx.config.profile.allowedDatabases,
  });

  const result = await ctx.db.query(guard.sql, {
    timeoutMs: ctx.config.guard.queryTimeoutMs,
  });

  const visible = result.rows.map((row) => String(Object.values(row)[0] ?? ""));

  const allowed = ctx.config.profile.allowedDatabases;
  const databases =
    allowed === "*" ? visible : visible.filter((name) => allowed.includes(name));

  databases.sort();

  return {
    sql: guard.sql,
    columns: [{ name: "database", type: "VARCHAR" }],
    rows: databases.map((database) => ({ database })),
    rowCount: databases.length,
    databases,
  };
}
