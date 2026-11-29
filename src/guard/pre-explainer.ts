import type { Db } from "../db";
import { describeError, GuardRejectError } from "../errors";

export interface PreExplainOptions {
  timeoutMs: number;
  fullScanRowThreshold: number;
}

export interface PreExplainOutcome {
  estimatedRows?: number;
  fullScan?: boolean;
  warning?: string;
}

interface ExplainPlanRow {
  type?: string | null;
  rows?: number | string | null;
}

/**
 * Run EXPLAIN before a SELECT. Policy rejections (a large full scan) propagate;
 * an EXPLAIN failure only degrades to static LIMIT enforcement and is surfaced
 * as a warning.
 */
export async function preExplain(
  sql: string,
  db: Db,
  options: PreExplainOptions
): Promise<PreExplainOutcome> {
  let rows: ExplainPlanRow[];

  try {
    const result = await db.query(`EXPLAIN ${sql}`, { timeoutMs: options.timeoutMs });
    rows = result.rows as ExplainPlanRow[];
  } catch (err) {
    if (err instanceof GuardRejectError) throw err;
    return {
      warning: `EXPLAIN pre-check failed, continuing without it: ${describeError(err)}`,
    };
  }

  if (!rows || rows.length === 0) {
    return { estimatedRows: 0, fullScan: false };
  }

  let estimatedRows = 0;
  let fullScan = false;

  for (const row of rows) {
    const rowCount =
      typeof row.rows === "number" ? row.rows : parseInt(String(row.rows ?? ""), 10) || 0;
    if (rowCount > estimatedRows) estimatedRows = rowCount;
    if (row.type && String(row.type).toLowerCase() === "all") fullScan = true;
  }

  if (fullScan && estimatedRows > options.fullScanRowThreshold) {
    throw new GuardRejectError(
      "REJECTED",
      `Query would scan too many rows (${estimatedRows} estimated) with a full table scan. Please add an index or narrow the query.`,
      sql
    );
  }

  return { estimatedRows, fullScan };
}
