import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";

export interface AuditEntry {
  ts: string;
  profile: string;
  database: string | null;
  command: string;
  sql?: string;
  /** Optional caller-supplied label (DBB_AUDIT_TAG), e.g. skill-tuning. */
  tag?: string;
  ok: boolean;
  code?: string;
  /** Human-readable failure detail, truncated to keep log lines bounded. */
  reason?: string;
  rowCount?: number;
  truncated?: boolean;
  durationMs: number;
}

/** Append one JSONL record. Auditing must never break a completed command. */
export async function writeAuditLog(
  logPath: string,
  entry: AuditEntry
): Promise<string | null> {
  try {
    await mkdir(path.dirname(logPath), { recursive: true });
    await appendFile(logPath, `${JSON.stringify(entry)}\n`, "utf8");
    return null;
  } catch (err) {
    return `Failed to write audit log ${logPath}: ${err instanceof Error ? err.message : String(err)}`;
  }
}
