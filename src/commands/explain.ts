import { GuardRejectError } from "../errors";
import { runExplain } from "../executor/query-runner";
import { runGuard } from "../guard/pipeline";
import type { CommandContext, CommandResult } from "./types";

export async function runExplainCommand(
  ctx: CommandContext,
  sql: string
): Promise<CommandResult> {
  const guard = runGuard(sql, {
    defaultLimit: ctx.config.guard.defaultLimit,
    maxLimit: ctx.config.guard.maxLimit,
    allowedDatabases: ctx.config.profile.allowedDatabases,
  });

  if (guard.type !== "SELECT") {
    throw new GuardRejectError(
      "REJECTED",
      "The explain command only accepts SELECT queries.",
      sql
    );
  }

  const plan = await runExplain(ctx.db, guard.sql, ctx.config.guard.explainTimeoutMs);

  return {
    sql: `EXPLAIN ${guard.sql}`,
    columns: plan.columns,
    rows: plan.rows,
    rowCount: plan.rows.length,
    limitApplied: guard.limitApplied,
  };
}
