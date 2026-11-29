import { describeError } from "../errors";
import type { CommandContext, CommandResult } from "./types";

type CheckStatus = "ok" | "warn" | "fail";

interface CheckRow {
  check: string;
  status: CheckStatus;
  detail: string;
}

export async function runDoctorCommand(ctx: CommandContext): Promise<CommandResult> {
  const checks: CheckRow[] = [];
  let exitCode = 0;

  checks.push({
    check: "config",
    status: "ok",
    detail: ctx.config.configPath ?? "environment only",
  });

  let visibleDatabases: string[] | null = null;

  try {
    const result = await ctx.db.query(
      "SELECT VERSION() AS version, CURRENT_USER() AS current_user_name",
      { timeoutMs: ctx.config.guard.queryTimeoutMs }
    );
    const row = result.rows[0] ?? {};
    checks.push({
      check: "connection",
      status: "ok",
      detail: `server ${String(row.version ?? "unknown")}, user ${String(row.current_user_name ?? "unknown")}`,
    });
  } catch (err) {
    checks.push({
      check: "connection",
      status: "fail",
      detail: describeError(err),
    });
    return toResult(checks, 1);
  }

  try {
    const result = await ctx.db.query("SHOW DATABASES", {
      timeoutMs: ctx.config.guard.queryTimeoutMs,
    });
    visibleDatabases = result.rows.map((row) => String(Object.values(row)[0] ?? ""));
  } catch (err) {
    checks.push({
      check: "databases",
      status: "warn",
      detail: `unable to list databases: ${describeError(err)}`,
    });
  }

  if (ctx.database) {
    const visible = visibleDatabases?.includes(ctx.database) ?? false;
    checks.push({
      check: "default database",
      status: visible ? "ok" : "fail",
      detail: visible ? ctx.database : `${ctx.database} is not visible to this account`,
    });
    if (!visible) exitCode = 1;
  } else {
    checks.push({
      check: "default database",
      status: "warn",
      detail: "not configured; use --db or set defaultDatabase",
    });
  }

  const allowed = ctx.config.profile.allowedDatabases;
  if (allowed === "*") {
    checks.push({
      check: "database allow-list",
      status: "warn",
      detail: `all databases allowed${visibleDatabases ? ` (${visibleDatabases.length} visible)` : ""}`,
    });
  } else if (visibleDatabases) {
    const missing = allowed.filter((name) => !visibleDatabases!.includes(name));
    checks.push({
      check: "database allow-list",
      status: missing.length === 0 ? "ok" : "warn",
      detail:
        missing.length === 0
          ? allowed.join(", ") || "(empty)"
          : `not visible: ${missing.join(", ")}; allowed: ${allowed.join(", ") || "(empty)"}`,
    });
  } else {
    checks.push({
      check: "database allow-list",
      status: "warn",
      detail: `could not verify: ${allowed.join(", ") || "(empty)"}`,
    });
  }

  const guard = ctx.config.guard;
  checks.push({
    check: "guard",
    status: "ok",
    detail: `limit=${guard.defaultLimit}/${guard.maxLimit}, fullScan=${guard.fullScanRowThreshold}, preExplain=${guard.preExplain}`,
  });

  return toResult(checks, exitCode);
}

function toResult(checks: CheckRow[], exitCode: number): CommandResult {
  return {
    columns: [
      { name: "check", type: "VARCHAR" },
      { name: "status", type: "VARCHAR" },
      { name: "detail", type: "VARCHAR" },
    ],
    rows: checks.map((check) => ({ ...check })),
    rowCount: checks.length,
    healthy: exitCode === 0,
    exitCode,
  };
}
