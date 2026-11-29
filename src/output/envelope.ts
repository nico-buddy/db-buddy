import type { ColumnMeta } from "../db";
import type { OutputFormat } from "../config/config";

export interface SuccessEnvelope {
  ok: true;
  command: string;
  profile: string;
  database: string | null;
  sql?: string;
  columns: ColumnMeta[];
  rows: Record<string, unknown>[];
  rowCount: number;
  truncated?: boolean;
  limitApplied?: number;
  estimatedRows?: number;
  dryRun?: boolean;
  databases?: string[];
  healthy?: boolean;
  warnings?: string[];
  durationMs: number;
}

export interface ErrorEnvelope {
  ok: false;
  command: string;
  code: string;
  reason: string;
  durationMs: number;
}

export type ResolvedFormat = Exclude<OutputFormat, "auto">;

export function resolveFormat(requested: OutputFormat, stdoutIsTTY: boolean): ResolvedFormat {
  if (requested === "auto") return stdoutIsTTY ? "table" : "json";
  return requested;
}
