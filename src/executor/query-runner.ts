import type { ColumnMeta, Db } from "../db";

export interface RunQueryOptions {
  timeoutMs: number;
  maxLimit: number;
  maxRowBytes: number;
  maxTotalBytes: number;
}

export interface QueryResult {
  columns: ColumnMeta[];
  rows: Record<string, unknown>[];
  rowCount: number;
  truncated: boolean;
}

export async function runQuery(
  db: Db,
  sql: string,
  options: RunQueryOptions
): Promise<QueryResult> {
  const result = await db.query(sql, { timeoutMs: options.timeoutMs });

  let rows = result.rows;
  let truncated = false;

  if (rows.length > options.maxLimit) {
    rows = rows.slice(0, options.maxLimit);
    truncated = true;
  }

  let totalBytes = 0;
  const kept: typeof rows = [];

  for (const row of rows) {
    let rowBytes = 0;

    for (const [key, value] of Object.entries(row)) {
      const size = byteLength(value);
      if (size > options.maxRowBytes) {
        row[key] = "[TRUNCATED]";
        rowBytes += byteLength(row[key]);
        truncated = true;
      } else {
        rowBytes += size;
      }
    }

    if (totalBytes + rowBytes > options.maxTotalBytes) {
      truncated = true;
      break;
    }

    totalBytes += rowBytes;
    kept.push(row);
  }

  rows = kept;

  return {
    columns: result.columns,
    rows,
    rowCount: rows.length,
    truncated,
  };
}

export async function runExplain(
  db: Db,
  sql: string,
  timeoutMs: number
): Promise<{ columns: ColumnMeta[]; rows: Record<string, unknown>[] }> {
  const result = await db.query(`EXPLAIN ${sql}`, { timeoutMs });
  return { columns: result.columns, rows: result.rows };
}

function byteLength(value: unknown): number {
  if (value === null || value === undefined) return 4;
  if (typeof value === "string") return Buffer.byteLength(value, "utf8");
  const serialized = typeof value === "object" ? JSON.stringify(value) : String(value);
  return Buffer.byteLength(serialized ?? "", "utf8");
}
