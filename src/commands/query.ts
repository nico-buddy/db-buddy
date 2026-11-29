import { GuardRejectError } from "../errors";
import { preExplain } from "../guard/pre-explainer";
import { runGuard } from "../guard/pipeline";
import { runQuery } from "../executor/query-runner";
import type { CommandContext, CommandResult } from "./types";

export interface QueryOptions {
  sql: string;
  noExplain: boolean;
  dryRun: boolean;
}

// Catch SHOW before parsing: some valid forms (e.g. SHOW TABLES LIKE 'x')
// are not understood by node-sql-parser and would surface as PARSE_FAILED.
const LEADING_SHOW =
  /^(?:(?:\s+)|(?:\/\*[\s\S]*?\*\/)|(?:--[^\n]*(?:\n|$))|(?:#[^\n]*(?:\n|$)))*show\b/i;

export async function runQueryCommand(
  ctx: CommandContext,
  options: QueryOptions
): Promise<CommandResult> {
  if (LEADING_SHOW.test(options.sql)) {
    throw new GuardRejectError(
      "REJECTED",
      "SHOW is not accepted by query; use dbb dbs, dbb tables, or dbb describe.",
      options.sql
    );
  }

  const guard = runGuard(options.sql, {
    defaultLimit: ctx.config.guard.defaultLimit,
    maxLimit: ctx.config.guard.maxLimit,
    allowedDatabases: ctx.config.profile.allowedDatabases,
  });

  if (guard.type === "SHOW") {
    throw new GuardRejectError(
      "REJECTED",
      "SHOW is not accepted by query; use dbb dbs, dbb tables, or dbb describe.",
      options.sql
    );
  }

  const warnings: string[] = [];
  let estimatedRows: number | undefined;

  if (guard.type === "SELECT" && ctx.config.guard.preExplain && !options.noExplain) {
    const pre = await preExplain(guard.sql, ctx.db, {
      timeoutMs: ctx.config.guard.explainTimeoutMs,
      fullScanRowThreshold: ctx.config.guard.fullScanRowThreshold,
    });
    if (pre.warning) warnings.push(pre.warning);
    estimatedRows = pre.estimatedRows;
  }

  if (options.dryRun) {
    return {
      sql: guard.sql,
      columns: [],
      rows: [],
      rowCount: 0,
      limitApplied: guard.limitApplied,
      estimatedRows,
      dryRun: true,
      warnings,
    };
  }

  const result = await runQuery(ctx.db, guard.sql, {
    timeoutMs: ctx.config.guard.queryTimeoutMs,
    maxLimit: ctx.config.guard.maxLimit,
    maxRowBytes: ctx.config.guard.maxRowBytes,
    maxTotalBytes: ctx.config.guard.maxTotalBytes,
  });

  return {
    sql: guard.sql,
    columns: result.columns,
    rows: result.rows,
    rowCount: result.rowCount,
    truncated: result.truncated,
    limitApplied: guard.limitApplied,
    estimatedRows,
    warnings,
  };
}
