import type { ColumnMeta, Db } from "../db";
import type { ResolvedConfig } from "../config/config";

export interface CommandContext {
  config: ResolvedConfig;
  db: Db;
  database: string | null;
}

export interface CommandResult {
  sql?: string;
  columns: ColumnMeta[];
  rows: Record<string, unknown>[];
  rowCount: number;
  truncated?: boolean;
  limitApplied?: number;
  estimatedRows?: number;
  dryRun?: boolean;
  databases?: string[];
  warnings?: string[];
  healthy?: boolean;
  exitCode?: number;
}
