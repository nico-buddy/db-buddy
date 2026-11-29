import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { writeAuditLog, type AuditEntry } from "./audit";
import { runConfigCommand } from "./commands/config";
import { runDbsCommand } from "./commands/dbs";
import { resolveDescribeTarget, runDescribeCommand, type DescribeTarget } from "./commands/describe";
import { runDoctorCommand } from "./commands/doctor";
import { runExplainCommand } from "./commands/explain";
import { runProfileCommand } from "./commands/profile";
import { runQueryCommand } from "./commands/query";
import { runTablesCommand } from "./commands/tables";
import type { CommandContext, CommandResult } from "./commands/types";
import {
  assertDatabaseAllowed,
  loadConfig,
  OUTPUT_FORMATS,
  type ConfigOverrides,
  type OutputFormat,
  type ResolvedConfig,
} from "./config/config";
import type { Db } from "./db";
import { createDb } from "./executor/connection";
import {
  AcquireTimeoutError,
  ConfigError,
  describeError,
  GuardRejectError,
  QueryTimeoutError,
  UsageError,
  type ErrorCode,
} from "./errors";
import { resolveFormat, type ResolvedFormat, type SuccessEnvelope } from "./output/envelope";
import { renderSuccess } from "./output/format";
import { VERSION } from "./version";

const COMMANDS = new Set([
  "query",
  "tables",
  "describe",
  "explain",
  "dbs",
  "doctor",
  "config",
  "profile",
]);
const SQL_COMMANDS = new Set(["query", "explain"]);

interface CliValues {
  profile?: string;
  config?: string;
  db?: string;
  format?: string;
  timeout?: string;
  limit?: string;
  file?: string;
  "no-explain"?: boolean;
  "dry-run"?: boolean;
  "audit-log"?: string;
  verbose?: boolean;
  help?: boolean;
  version?: boolean;
}

export interface CliDeps {
  stdout?: NodeJS.WritableStream;
  stderr?: NodeJS.WritableStream;
  stdin?: NodeJS.ReadableStream;
  stdoutIsTTY?: boolean;
  stdinIsTTY?: boolean;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  homeDir?: string;
  platform?: NodeJS.Platform;
  dbFactory?: (config: ResolvedConfig, database: string | null) => Db;
}

export async function runCli(argv: string[], deps: CliDeps = {}): Promise<number> {
  const started = Date.now();
  const stdout = deps.stdout ?? process.stdout;
  const stderr = deps.stderr ?? process.stderr;
  const stdin = deps.stdin ?? process.stdin;
  const cwd = deps.cwd ?? process.cwd();
  const env = deps.env ?? process.env;
  const auditTag = env.DBB_AUDIT_TAG?.trim() || undefined;
  const stdoutIsTTY = deps.stdoutIsTTY ?? Boolean(process.stdout.isTTY);
  const stdinIsTTY = deps.stdinIsTTY ?? Boolean(process.stdin.isTTY);

  let values: CliValues = {};
  let command = "dbb";
  let config: ResolvedConfig | undefined;
  let format: ResolvedFormat = stdoutIsTTY ? "table" : "json";
  let database: string | null = null;
  let executedSql: string | undefined;
  let db: Db | undefined;

  try {
    const parsed = parseCliArgs(argv);
    values = parsed.values;
    const positionals = parsed.positionals;

    if (values.format !== undefined && !isOutputFormat(values.format)) {
      throw new UsageError(`--format must be one of: ${OUTPUT_FORMATS.join(", ")}`);
    }
    format = resolveFormat(
      (values.format as OutputFormat | undefined) ?? envFormat(env) ?? "auto",
      stdoutIsTTY
    );

    if (values.version) {
      stdout.write(`dbb ${VERSION}\n`);
      return 0;
    }

    const requestedCommand = positionals[0];
    if (!requestedCommand || values.help || requestedCommand === "help") {
      stdout.write(`${HELP}\n`);
      return 0;
    }

    command = requestedCommand;
    if (!COMMANDS.has(command)) {
      throw new UsageError(`Unknown command "${command}"`);
    }

    const args = positionals.slice(1);
    validateCommandOptions(command, args, values);

    const limit = positiveInteger(values.limit, "--limit");
    const timeout = positiveInteger(values.timeout, "--timeout");

    if (!deps.env) {
      loadDotEnv(cwd);
    }

    if (command === "config" || command === "profile") {
      format = resolveFormat(
        (values.format as OutputFormat | undefined) ?? envFormat(env) ?? "auto",
        stdoutIsTTY
      );
      const options = {
        args,
        configPath: values.config,
        env,
        cwd,
        homeDir: deps.homeDir,
        platform: deps.platform,
      };
      const result =
        command === "config"
          ? runConfigCommand(options)
          : runProfileCommand(options);
      const durationMs = Date.now() - started;

      if (format === "json") {
        stdout.write(`${JSON.stringify({ ...result.data, durationMs }, null, 2)}\n`);
      } else {
        stdout.write(`${result.message}\n`);
      }
      return 0;
    }

    const overrides: ConfigOverrides = {
      configPath: values.config,
      profile: values.profile,
      db: values.db,
      limit,
      timeout,
      format: values.format as OutputFormat | undefined,
      auditLog: values["audit-log"],
    };

    config = loadConfig(overrides, {
      env,
      cwd,
      homeDir: deps.homeDir,
      platform: deps.platform,
      requireExplicitProfile: true,
    });
    format = resolveFormat(config.output.format, stdoutIsTTY);

    let describeTarget: DescribeTarget | undefined;
    if (command === "describe") {
      describeTarget = resolveDescribeTarget(args[0], values.db);
      database = describeTarget.database ?? config.profile.defaultDatabase;
    } else if (command === "dbs") {
      database = null;
    } else {
      database = config.profile.defaultDatabase;
    }

    if (command !== "dbs") {
      assertDatabaseAllowed(config.profile, database);
    }
    if ((command === "tables" || command === "describe") && !database) {
      throw new UsageError(
        "No database selected. Use --db, database.table, or set defaultDatabase in the profile."
      );
    }

    if (SQL_COMMANDS.has(command)) {
      executedSql = await resolveSqlInput(
        args,
        values.file,
        stdin,
        stdinIsTTY,
        cwd
      );
    }

    const connectionDatabase = command === "dbs" || command === "doctor" ? null : database;
    const factory = deps.dbFactory ?? defaultDbFactory;
    db = factory(config, connectionDatabase);

    const ctx: CommandContext = { config, db, database };
    const result = await executeCommand(ctx, command, executedSql, describeTarget, values);

    for (const warning of result.warnings ?? []) {
      stderr.write(`warning: ${warning}\n`);
    }

    const durationMs = Date.now() - started;
    const envelope: SuccessEnvelope = {
      ok: true,
      command,
      profile: config.profile.name,
      database,
      sql: result.sql,
      columns: result.columns,
      rows: result.rows,
      rowCount: result.rowCount,
      truncated: result.truncated,
      limitApplied: result.limitApplied,
      estimatedRows: result.estimatedRows,
      dryRun: result.dryRun,
      databases: result.databases,
      healthy: result.healthy,
      warnings: result.warnings && result.warnings.length > 0 ? result.warnings : undefined,
      durationMs,
    };

    if (result.dryRun) {
      if (format === "json") {
        stdout.write(`${JSON.stringify(envelope, null, 2)}\n`);
      } else {
        stdout.write(`${renderDryRun(result, database)}\n`);
      }
    } else {
      const text = renderSuccess(envelope, format, {
        maxColWidth: config.output.maxColWidth,
      });
      if (text.length > 0) stdout.write(`${text}\n`);
    }

    await maybeAudit(
      config,
      {
        ts: new Date().toISOString(),
        profile: config.profile.name,
        database,
        command,
        sql: result.sql,
        tag: auditTag,
        ok: true,
        rowCount: result.rowCount,
        truncated: result.truncated,
        durationMs,
      },
      stderr
    );

    return result.exitCode ?? 0;
  } catch (err) {
    const durationMs = Date.now() - started;
    const code = errorCodeFor(err);
    const reason = describeError(err);

    if (config) {
      await maybeAudit(
        config,
        {
          ts: new Date().toISOString(),
          profile: config.profile.name,
          database,
          command,
          sql: executedSql,
          tag: auditTag,
          ok: false,
          code,
          reason: reason.slice(0, 500),
          durationMs,
        },
        stderr
      );
    }

    if (format === "json") {
      stdout.write(
        `${JSON.stringify({ ok: false, command, code, reason, durationMs }, null, 2)}\n`
      );
    } else {
      stderr.write(`dbb: ${reason}\n`);
      if (err instanceof UsageError) {
        stderr.write("Run 'dbb --help' for usage.\n");
      }
    }

    if (values.verbose && err instanceof Error && err.stack) {
      stderr.write(`${err.stack}\n`);
    }

    return exitCodeFor(err);
  } finally {
    if (db) {
      await db.close().catch(() => {});
    }
  }
}

function parseCliArgs(argv: string[]): { values: CliValues; positionals: string[] } {
  try {
    const parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        profile: { type: "string", short: "p" },
        config: { type: "string", short: "c" },
        db: { type: "string", short: "d" },
        format: { type: "string" },
        timeout: { type: "string" },
        limit: { type: "string" },
        file: { type: "string", short: "f" },
        "no-explain": { type: "boolean" },
        "dry-run": { type: "boolean" },
        "audit-log": { type: "string" },
        verbose: { type: "boolean", short: "v" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "V" },
      },
    });

    return { values: parsed.values as CliValues, positionals: parsed.positionals };
  } catch (err) {
    throw new UsageError(err instanceof Error ? err.message : String(err));
  }
}

function validateCommandOptions(
  command: string,
  args: string[],
  values: CliValues
): void {
  if (command === "config" || command === "profile") {
    if (values.profile !== undefined) {
      throw new UsageError(
        `--profile is not valid for ${command}; pass the profile as an argument`
      );
    }
    if (
      values.db !== undefined ||
      values.limit !== undefined ||
      values.timeout !== undefined ||
      values.file !== undefined ||
      values["no-explain"] ||
      values["dry-run"] ||
      values["audit-log"] !== undefined
    ) {
      throw new UsageError(
        `--db/--limit/--timeout/--file/--no-explain/--dry-run/--audit-log are not valid for ${command}`
      );
    }
    if (args.length === 0) {
      throw new UsageError(
        command === "config"
          ? "Usage: dbb config <path|remove-db|remove-profile> ..."
          : "Usage: dbb profile list"
      );
    }
    return;
  }

  const isSqlCommand = SQL_COMMANDS.has(command);

  if (values.file !== undefined && !isSqlCommand) {
    throw new UsageError("--file is only valid for query and explain");
  }
  if (values["dry-run"] && command !== "query") {
    throw new UsageError("--dry-run is only valid for query");
  }
  if (values["no-explain"] && command !== "query") {
    throw new UsageError("--no-explain is only valid for query");
  }
  if (values.limit !== undefined && !isSqlCommand) {
    throw new UsageError("--limit is only valid for query and explain");
  }
  if (values.db !== undefined && command === "dbs") {
    throw new UsageError("--db is not valid for dbs; it lists all allowed databases");
  }

  if (isSqlCommand && args.length > 1) {
    throw new UsageError(`Unexpected arguments: ${args.slice(1).join(" ")}`);
  }
  if (command === "describe" && args.length !== 1) {
    throw new UsageError("Usage: dbb describe <table|database.table>");
  }
  if ((command === "tables" || command === "dbs" || command === "doctor") && args.length > 0) {
    throw new UsageError(`Unexpected arguments: ${args.join(" ")}`);
  }
}

async function resolveSqlInput(
  args: string[],
  file: string | undefined,
  stdin: NodeJS.ReadableStream,
  stdinIsTTY: boolean,
  cwd: string
): Promise<string> {
  if (file !== undefined && args.length > 0) {
    throw new UsageError("Use either --file or a SQL argument, not both");
  }

  let sql: string;

  if (file !== undefined) {
    const filePath = path.resolve(cwd, file);
    try {
      sql = fs.readFileSync(filePath, "utf8");
    } catch (err) {
      throw new UsageError(
        `Failed to read SQL file ${filePath}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  } else if (args.length === 1 && args[0] !== "-") {
    sql = args[0];
  } else if (args.length === 1 || !stdinIsTTY) {
    sql = await readStream(stdin);
  } else {
    throw new UsageError("Missing SQL. Pass it as an argument, with --file, or pipe it on stdin.");
  }

  sql = sql.replace(/^\uFEFF/, "").trim();
  if (!sql) {
    throw new UsageError("SQL is empty");
  }
  return sql;
}

async function readStream(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream as AsyncIterable<Buffer | string>) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function executeCommand(
  ctx: CommandContext,
  command: string,
  sql: string | undefined,
  describeTarget: DescribeTarget | undefined,
  values: CliValues
): Promise<CommandResult> {
  switch (command) {
    case "query":
      return runQueryCommand(ctx, {
        sql: sql!,
        noExplain: Boolean(values["no-explain"]),
        dryRun: Boolean(values["dry-run"]),
      });
    case "explain":
      return runExplainCommand(ctx, sql!);
    case "tables":
      return runTablesCommand(ctx);
    case "describe":
      return runDescribeCommand(ctx, describeTarget!);
    case "dbs":
      return runDbsCommand(ctx);
    case "doctor":
      return runDoctorCommand(ctx);
    default:
      throw new UsageError(`Unknown command "${command}"`);
  }
}

function defaultDbFactory(config: ResolvedConfig, database: string | null): Db {
  return createDb({
    host: config.profile.host,
    port: config.profile.port,
    user: config.profile.user,
    password: config.profile.password,
    database,
    connectTimeoutMs: 10000,
    acquireTimeoutMs: config.guard.acquireTimeoutMs,
    poolSize: 2,
    queueLimit: 10,
    charset: "utf8mb4",
    ssl: config.profile.ssl,
  });
}

function loadDotEnv(cwd: string): void {
  const envPath = path.join(cwd, ".env");
  if (!fs.existsSync(envPath)) return;

  try {
    process.loadEnvFile(envPath);
  } catch (err) {
    throw new ConfigError(
      `Failed to load ${envPath}: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

function envFormat(env: NodeJS.ProcessEnv): OutputFormat | undefined {
  const value = env.DBB_FORMAT;
  return value && isOutputFormat(value) ? value : undefined;
}

function isOutputFormat(value: string): value is OutputFormat {
  return (OUTPUT_FORMATS as readonly string[]).includes(value);
}

function positiveInteger(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value) || Number(value) <= 0) {
    throw new UsageError(`${flag} must be a positive integer`);
  }
  return Number(value);
}

function renderDryRun(result: CommandResult, database: string | null): string {
  const lines = [`SQL: ${result.sql ?? ""}`];
  if (database) lines.push(`Database: ${database}`);
  if (result.limitApplied !== undefined) lines.push(`Limit applied: ${result.limitApplied}`);
  if (result.estimatedRows !== undefined) lines.push(`Estimated rows: ${result.estimatedRows}`);
  lines.push("Not executed (dry run).");
  return lines.join("\n");
}

async function maybeAudit(
  config: ResolvedConfig,
  entry: AuditEntry,
  stderr: NodeJS.WritableStream
): Promise<void> {
  if (!config.audit.enabled || !config.audit.path) return;
  const warning = await writeAuditLog(config.audit.path, entry);
  if (warning) stderr.write(`warning: ${warning}\n`);
}

function exitCodeFor(err: unknown): number {
  if (err instanceof GuardRejectError) return 3;
  if (err instanceof QueryTimeoutError || err instanceof AcquireTimeoutError) return 4;
  if (err instanceof ConfigError || err instanceof UsageError) return 2;
  return 1;
}

function errorCodeFor(err: unknown): ErrorCode {
  if (err instanceof GuardRejectError) return err.code;
  if (err instanceof QueryTimeoutError || err instanceof AcquireTimeoutError) return "TIMEOUT";
  if (err instanceof ConfigError) return "CONFIG";
  if (err instanceof UsageError) return "USAGE";

  if (err && typeof err === "object" && typeof (err as { code?: unknown }).code === "string") {
    const code = (err as { code: string }).code;
    if (/^(ECONN|ENOTFOUND|ETIMEDOUT|ER_ACCESS_DENIED)/.test(code)) {
      return "CONNECTION";
    }
    if (code.startsWith("ER_") || code.startsWith("PROTOCOL_")) {
      return "DB";
    }
  }

  return "UNKNOWN";
}

const HELP = `dbb — read-only MySQL CLI for humans and AI agents

Usage:
  dbb <command> [arguments] [options]

Commands:
  query <sql|->        Run a read-only query (SELECT, EXPLAIN or DESCRIBE)
  tables               List tables in the selected database
  describe <table>     Describe a table (also accepts database.table)
  explain <sql|->      Show the execution plan for a SELECT
  dbs                  List allowed and visible databases
  doctor               Check config, connectivity and database access
  profile list         List configured environments (no passwords)
  config <action>      Manage dbb.config.json

Config actions:
  dbb config path
  dbb config remove-db <profile> <database>
  dbb config remove-profile <profile>

SQL input:
  Pass SQL as an argument, use - for stdin, or use -f/--file.
  When stdin is piped, query and explain read SQL from it.

Options:
  -p, --profile <name>    Environment profile (required when config defines profiles)
  -c, --config <path>     Config file
  -d, --db <name>         Default database for this call
  -f, --file <path>       Read SQL from a file
      --format <fmt>      auto|table|json|csv|tsv (default: auto)
      --limit <n>         Default LIMIT for queries without one
      --timeout <ms>      Query timeout override
      --no-explain        Skip the EXPLAIN pre-check
      --dry-run           Guard + EXPLAIN only, do not execute
      --audit-log <path>  Append a JSONL audit record
  -v, --verbose           Print stack traces
  -h, --help              Show this help
  -V, --version           Show version

Exit codes:
  0 ok | 1 database error | 2 usage/config | 3 guard rejected | 4 timeout | 130 interrupted

Config discovery:
  --config > $DBB_CONFIG > ./dbb.config.json > user config
  User config: %APPDATA%\\dbb\\config.json (Windows) or ~/.config/dbb/config.json

Environment:
  DBB_PROFILE, DBB_HOST, DBB_PORT, DBB_USER, DBB_PASSWORD, DBB_DATABASE
  TLS: DBB_SSL, DBB_SSL_CA, DBB_SSL_CERT, DBB_SSL_KEY, DBB_SSL_REJECT_UNAUTHORIZED
  Audit label: DBB_AUDIT_TAG (written to audit.jsonl as tag)
  Legacy: MYSQL_HOST, MYSQL_PORT, MYSQL_USER, MYSQL_PASSWORD, MYSQL_DATABASE
  .env in the current directory is loaded automatically

Examples:
  dbb profile list
  dbb query "select id, name from users limit 5" --profile crm-dev
  echo "select count(*) from orders" | dbb query - --profile crm-dev
  dbb query -f report.sql --format csv --profile crm-dev > report.csv
  dbb query "select * from big_table" --dry-run --profile crm-dev --format json
  dbb describe crm.users --profile crm-pro
  dbb explain "select * from users where id = 1" --profile crm-dev
  dbb config remove-db dev oa
  dbb config remove-profile dev`;
