import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ConfigError, GuardRejectError } from "../errors";
import type { AllowedDatabases } from "../guard/database-access";

export type OutputFormat = "auto" | "table" | "json" | "csv" | "tsv";

export const OUTPUT_FORMATS: readonly OutputFormat[] = ["auto", "table", "json", "csv", "tsv"];

export interface GuardSettings {
  defaultLimit: number;
  maxLimit: number;
  fullScanRowThreshold: number;
  preExplain: boolean;
  queryTimeoutMs: number;
  explainTimeoutMs: number;
  acquireTimeoutMs: number;
  maxRowBytes: number;
  maxTotalBytes: number;
}

export interface OutputSettings {
  format: OutputFormat;
  maxColWidth: number;
}

export interface SslSettings {
  ca?: string;
  cert?: string;
  key?: string;
  rejectUnauthorized: boolean;
}

export interface AuditSettings {
  enabled: boolean;
  path: string | null;
}

export interface ResolvedProfile {
  name: string;
  host: string;
  port: number;
  user: string;
  password: string;
  defaultDatabase: string | null;
  allowedDatabases: AllowedDatabases;
  ssl: SslSettings | null;
}

export interface ResolvedConfig {
  profile: ResolvedProfile;
  guard: GuardSettings;
  output: OutputSettings;
  audit: AuditSettings;
  configPath: string | null;
}

export interface ConfigOverrides {
  configPath?: string;
  profile?: string;
  db?: string;
  limit?: number;
  timeout?: number;
  format?: OutputFormat;
  auditLog?: string;
}

export interface LoadConfigOptions {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  homeDir?: string;
  platform?: NodeJS.Platform;
  requireExplicitProfile?: boolean;
}

export interface ConfigPathOptions extends LoadConfigOptions {
  configPath?: string;
}

interface ProfileFile {
  host?: unknown;
  port?: unknown;
  user?: unknown;
  password?: unknown;
  passwordEnv?: unknown;
  defaultDatabase?: unknown;
  databases?: unknown;
  ssl?: unknown;
}

interface ConfigFile {
  defaultProfile?: unknown;
  profiles?: unknown;
  guard?: unknown;
  output?: unknown;
  audit?: unknown;
}

const DEFAULT_GUARD: GuardSettings = {
  defaultLimit: 1000,
  maxLimit: 10000,
  fullScanRowThreshold: 10000,
  preExplain: true,
  queryTimeoutMs: 30000,
  explainTimeoutMs: 5000,
  acquireTimeoutMs: 5000,
  maxRowBytes: 1048576,
  maxTotalBytes: 16 * 1024 * 1024,
};

export function loadConfig(
  overrides: ConfigOverrides = {},
  options: LoadConfigOptions = {}
): ResolvedConfig {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const homeDir = options.homeDir ?? os.homedir();
  const platform = options.platform ?? process.platform;

  const configPath = resolveConfigPath({
    configPath: overrides.configPath,
    env,
    cwd,
    homeDir,
    platform,
  });
  const file = configPath ? readConfigFile(configPath) : {};

  const guard = resolveGuardSettings(file, env, overrides);
  const output = resolveOutputSettings(file, env, overrides);
  const audit = resolveAuditSettings(file, env, overrides);
  const profile = resolveProfile(
    file,
    overrides,
    env,
    configPath ? path.dirname(configPath) : cwd,
    cwd,
    options.requireExplicitProfile ?? false
  );

  return { profile, guard, output, audit, configPath };
}

export function assertDatabaseAllowed(
  profile: ResolvedProfile,
  database: string | null
): void {
  if (!database) return;
  if (profile.allowedDatabases === "*") return;
  if (!profile.allowedDatabases.includes(database)) {
    const list =
      profile.allowedDatabases.length > 0 ? profile.allowedDatabases.join(", ") : "(none)";
    throw new GuardRejectError(
      "REJECTED",
      `Database "${database}" is not allowed. Allowed databases: ${list}`,
      ""
    );
  }
}

/** Locate the config file without requiring credentials. */
export function resolveConfigPath(options: ConfigPathOptions = {}): string | null {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const homeDir = options.homeDir ?? os.homedir();
  const platform = options.platform ?? process.platform;
  return discoverConfigPath(options.configPath, env, cwd, homeDir, platform);
}

function discoverConfigPath(
  explicit: string | undefined,
  env: NodeJS.ProcessEnv,
  cwd: string,
  homeDir: string,
  platform: NodeJS.Platform
): string | null {
  if (explicit) {
    const resolved = path.resolve(cwd, explicit);
    if (!fs.existsSync(resolved)) {
      throw new ConfigError(`Config file not found: ${resolved}`);
    }
    return resolved;
  }

  if (env.DBB_CONFIG) {
    const resolved = path.resolve(cwd, env.DBB_CONFIG);
    if (!fs.existsSync(resolved)) {
      throw new ConfigError(`Config file from DBB_CONFIG not found: ${resolved}`);
    }
    return resolved;
  }

  const local = path.join(cwd, "dbb.config.json");
  if (fs.existsSync(local)) return local;

  const userConfig =
    platform === "win32"
      ? path.join(env.APPDATA ?? path.join(homeDir, "AppData", "Roaming"), "dbb", "config.json")
      : path.join(env.XDG_CONFIG_HOME ?? path.join(homeDir, ".config"), "dbb", "config.json");

  return fs.existsSync(userConfig) ? userConfig : null;
}

function readConfigFile(filePath: string): ConfigFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new ConfigError(`Failed to parse config file ${filePath}: ${message}`);
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ConfigError(`Config file ${filePath} must contain a single JSON object`);
  }

  return parsed as ConfigFile;
}

function resolveProfile(
  file: ConfigFile,
  overrides: ConfigOverrides,
  env: NodeJS.ProcessEnv,
  configDir: string,
  cwd: string,
  requireExplicitProfile: boolean
): ResolvedProfile {
  const profiles = asObject(file.profiles, "profiles");
  const hasProfiles = profiles !== undefined && Object.keys(profiles).length > 0;

  const explicitProfile = overrides.profile ?? envString(env, "DBB_PROFILE");

  if (hasProfiles && requireExplicitProfile && !explicitProfile) {
    const names = Object.keys(profiles!);
    throw new ConfigError(
      `No profile specified. Use --profile <name> or set DBB_PROFILE. ` +
        `Available profiles: ${names.join(", ")}. Run "dbb profile list" for details.`
    );
  }

  const requested =
    explicitProfile ??
    (typeof file.defaultProfile === "string" ? file.defaultProfile : undefined);

  if (!hasProfiles && requested && requested !== "default") {
    throw new ConfigError(`Unknown profile "${requested}": the config file defines no profiles`);
  }

  const profileName = requested ?? (hasProfiles ? Object.keys(profiles!)[0] : "default");

  let fileProfile: ProfileFile = {};
  if (hasProfiles) {
    const entry = profiles![profileName];
    if (entry === undefined || entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new ConfigError(`Unknown profile "${profileName}" in config file`);
    }
    fileProfile = entry as ProfileFile;
  }

  const host =
    envString(env, "DBB_HOST") ??
    asString(fileProfile.host, `profiles.${profileName}.host`) ??
    envString(env, "MYSQL_HOST") ??
    "localhost";

  const port = toInteger(
    env.DBB_PORT ?? fileProfile.port ?? env.MYSQL_PORT ?? 3306,
    `profiles.${profileName}.port`
  );
  if (port < 1 || port > 65535) {
    throw new ConfigError(`profiles.${profileName}.port must be between 1 and 65535`);
  }

  const user =
    envString(env, "DBB_USER") ??
    asString(fileProfile.user, `profiles.${profileName}.user`) ??
    envString(env, "MYSQL_USER") ??
    "";

  if (!user) {
    throw new ConfigError(
      "Missing MySQL user. Set profiles.<name>.user, DBB_USER, or MYSQL_USER."
    );
  }

  const passwordEnv = asString(
    fileProfile.passwordEnv,
    `profiles.${profileName}.passwordEnv`
  );
  const passwordFromEnv = passwordEnv ? env[passwordEnv] : undefined;
  if (
    passwordEnv &&
    passwordFromEnv === undefined &&
    fileProfile.password === undefined &&
    env.DBB_PASSWORD === undefined &&
    env.MYSQL_PASSWORD === undefined
  ) {
    throw new ConfigError(
      `Environment variable ${passwordEnv} referenced by profiles.${profileName}.passwordEnv is not set`
    );
  }

  const password =
    passwordFromEnv ??
    env.DBB_PASSWORD ??
    asString(fileProfile.password, `profiles.${profileName}.password`) ??
    env.MYSQL_PASSWORD ??
    "";

  const fileDefaultDatabase = asString(
    fileProfile.defaultDatabase,
    `profiles.${profileName}.defaultDatabase`
  );

  const envDefaultDatabase = normalizeDatabase(env.DBB_DATABASE ?? env.MYSQL_DATABASE);

  const selectedDatabase =
    normalizeDatabase(
      overrides.db ??
        env.DBB_DATABASE ??
        fileDefaultDatabase ??
        (hasProfiles ? undefined : env.MYSQL_DATABASE)
    );

  const allowedDatabases = resolveAllowedDatabases(
    fileProfile.databases,
    profileName,
    hasProfiles ? fileDefaultDatabase ?? selectedDatabase : envDefaultDatabase ?? selectedDatabase
  );

  if (
    allowedDatabases !== "*" &&
    fileDefaultDatabase &&
    !allowedDatabases.includes(fileDefaultDatabase)
  ) {
    throw new ConfigError(
      `profiles.${profileName}.defaultDatabase "${fileDefaultDatabase}" is not in its databases allow-list`
    );
  }

  return {
    name: profileName,
    host,
    port,
    user,
    password,
    defaultDatabase: selectedDatabase,
    allowedDatabases,
    ssl: resolveSslSettings(fileProfile.ssl, profileName, configDir, cwd, env),
  };
}

function resolveSslSettings(
  value: unknown,
  profileName: string,
  configDir: string,
  cwd: string,
  env: NodeJS.ProcessEnv
): SslSettings | null {
  const field = `profiles.${profileName}.ssl`;
  let enabled = false;
  let options: Record<string, unknown> = {};

  if (value !== undefined) {
    if (typeof value === "boolean") {
      enabled = value;
    } else if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      options = value as Record<string, unknown>;
      if (options.enabled !== undefined) {
        if (typeof options.enabled !== "boolean") {
          throw new ConfigError(`${field}.enabled must be a boolean`);
        }
        enabled = options.enabled;
      } else {
        enabled = true;
      }
    } else {
      throw new ConfigError(`${field} must be a boolean or an object`);
    }
  }

  if (
    options.rejectUnauthorized !== undefined &&
    typeof options.rejectUnauthorized !== "boolean"
  ) {
    throw new ConfigError(`${field}.rejectUnauthorized must be a boolean`);
  }

  const envEnabled =
    env.DBB_SSL === undefined ? undefined : toBoolean(env.DBB_SSL, "DBB_SSL");
  const envHasFiles = Boolean(env.DBB_SSL_CA ?? env.DBB_SSL_CERT ?? env.DBB_SSL_KEY);

  if (envEnabled !== undefined) {
    enabled = envEnabled;
  } else if (envHasFiles) {
    enabled = true;
  }

  if (!enabled) return null;

  const readFile = (key: "ca" | "cert" | "key", envKey: string): string | undefined => {
    const envValue = envString(env, envKey);
    const fileValue = options[key];
    if (fileValue !== undefined && typeof fileValue !== "string") {
      throw new ConfigError(`${field}.${key} must be a file path`);
    }
    const configured = envValue ?? (fileValue as string | undefined);
    if (!configured) return undefined;

    const resolved = path.isAbsolute(configured)
      ? configured
      : path.resolve(envValue !== undefined ? cwd : configDir, configured);
    try {
      return fs.readFileSync(resolved, "utf8");
    } catch (err) {
      throw new ConfigError(
        `Failed to read TLS ${key} file ${resolved}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  const ssl: SslSettings = {
    rejectUnauthorized:
      env.DBB_SSL_REJECT_UNAUTHORIZED === undefined
        ? (options.rejectUnauthorized as boolean | undefined) ?? true
        : toBoolean(env.DBB_SSL_REJECT_UNAUTHORIZED, "DBB_SSL_REJECT_UNAUTHORIZED"),
  };

  const ca = readFile("ca", "DBB_SSL_CA");
  const cert = readFile("cert", "DBB_SSL_CERT");
  const key = readFile("key", "DBB_SSL_KEY");
  if (ca !== undefined) ssl.ca = ca;
  if (cert !== undefined) ssl.cert = cert;
  if (key !== undefined) ssl.key = key;

  return ssl;
}

function resolveAllowedDatabases(
  value: unknown,
  profileName: string,
  implicitDatabase: string | null
): AllowedDatabases {
  if (value === undefined) {
    return implicitDatabase ? [implicitDatabase] : [];
  }
  if (value === "*") return "*";
  if (Array.isArray(value)) {
    const databases = value.map((item, index) => {
      if (typeof item !== "string" || item.trim() === "") {
        throw new ConfigError(
          `profiles.${profileName}.databases[${index}] must be a non-empty string`
        );
      }
      return item.trim();
    });
    return databases;
  }
  throw new ConfigError(`profiles.${profileName}.databases must be "*" or an array of strings`);
}

function resolveGuardSettings(
  file: ConfigFile,
  env: NodeJS.ProcessEnv,
  overrides: ConfigOverrides
): GuardSettings {
  const guard = asObject(file.guard, "guard") ?? {};

  const settings: GuardSettings = {
    defaultLimit: toInteger(
      overrides.limit ?? env.DBB_DEFAULT_LIMIT ?? guard.defaultLimit ?? DEFAULT_GUARD.defaultLimit,
      "guard.defaultLimit"
    ),
    maxLimit: toInteger(
      env.DBB_MAX_LIMIT ?? guard.maxLimit ?? DEFAULT_GUARD.maxLimit,
      "guard.maxLimit"
    ),
    fullScanRowThreshold: toInteger(
      env.DBB_FULL_SCAN_ROW_THRESHOLD ??
        guard.fullScanRowThreshold ??
        DEFAULT_GUARD.fullScanRowThreshold,
      "guard.fullScanRowThreshold"
    ),
    preExplain: toBoolean(
      env.DBB_PRE_EXPLAIN ?? guard.preExplain ?? DEFAULT_GUARD.preExplain,
      "guard.preExplain"
    ),
    queryTimeoutMs: toInteger(
      overrides.timeout ??
        env.DBB_QUERY_TIMEOUT_MS ??
        guard.queryTimeoutMs ??
        DEFAULT_GUARD.queryTimeoutMs,
      "guard.queryTimeoutMs"
    ),
    explainTimeoutMs: toInteger(
      env.DBB_EXPLAIN_TIMEOUT_MS ?? guard.explainTimeoutMs ?? DEFAULT_GUARD.explainTimeoutMs,
      "guard.explainTimeoutMs"
    ),
    acquireTimeoutMs: toInteger(
      env.DBB_ACQUIRE_TIMEOUT_MS ?? guard.acquireTimeoutMs ?? DEFAULT_GUARD.acquireTimeoutMs,
      "guard.acquireTimeoutMs"
    ),
    maxRowBytes: toInteger(
      env.DBB_MAX_ROW_BYTES ?? guard.maxRowBytes ?? DEFAULT_GUARD.maxRowBytes,
      "guard.maxRowBytes"
    ),
    maxTotalBytes: toInteger(
      env.DBB_MAX_TOTAL_BYTES ?? guard.maxTotalBytes ?? DEFAULT_GUARD.maxTotalBytes,
      "guard.maxTotalBytes"
    ),
  };

  if (settings.defaultLimit < 0) {
    throw new ConfigError("guard.defaultLimit must be >= 0");
  }
  if (settings.maxLimit < settings.defaultLimit) {
    throw new ConfigError("guard.maxLimit must be >= guard.defaultLimit");
  }
  if (settings.fullScanRowThreshold < 0) {
    throw new ConfigError("guard.fullScanRowThreshold must be >= 0");
  }
  if (settings.queryTimeoutMs <= 0 || settings.explainTimeoutMs <= 0) {
    throw new ConfigError("Query and EXPLAIN timeouts must be > 0");
  }
  if (settings.acquireTimeoutMs <= 0 || settings.maxRowBytes <= 0) {
    throw new ConfigError("acquireTimeoutMs and maxRowBytes must be > 0");
  }
  if (settings.maxTotalBytes <= 0) {
    throw new ConfigError("guard.maxTotalBytes must be > 0");
  }

  return settings;
}

function resolveOutputSettings(
  file: ConfigFile,
  env: NodeJS.ProcessEnv,
  overrides: ConfigOverrides
): OutputSettings {
  const output = asObject(file.output, "output") ?? {};
  const rawFormat = overrides.format ?? env.DBB_FORMAT ?? output.format ?? "auto";

  if (typeof rawFormat !== "string" || !OUTPUT_FORMATS.includes(rawFormat as OutputFormat)) {
    throw new ConfigError(`output.format must be one of: ${OUTPUT_FORMATS.join(", ")}`);
  }

  const maxColWidth = toInteger(
    env.DBB_MAX_COL_WIDTH ?? output.maxColWidth ?? 60,
    "output.maxColWidth"
  );
  if (maxColWidth < 4) {
    throw new ConfigError("output.maxColWidth must be >= 4");
  }

  return { format: rawFormat as OutputFormat, maxColWidth };
}

function resolveAuditSettings(
  file: ConfigFile,
  env: NodeJS.ProcessEnv,
  overrides: ConfigOverrides
): AuditSettings {
  const audit = asObject(file.audit, "audit") ?? {};

  const overridePath = overrides.auditLog ?? envString(env, "DBB_AUDIT_LOG");
  const configuredPath = asString(audit.path, "audit.path") ?? null;
  const pathValue = overridePath ?? configuredPath;

  const explicitEnabled = audit.enabled;
  if (explicitEnabled !== undefined && typeof explicitEnabled !== "boolean") {
    throw new ConfigError("audit.enabled must be a boolean");
  }
  if (explicitEnabled === true && !pathValue) {
    throw new ConfigError("audit.enabled is true but audit.path is not set");
  }

  const enabled = overridePath
    ? true
    : explicitEnabled === false
      ? false
      : Boolean(pathValue);

  return {
    enabled: enabled && Boolean(pathValue),
    path: pathValue,
  };
}

function normalizeDatabase(value: string | undefined): string | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > 64) {
    throw new ConfigError("Database name must be at most 64 characters");
  }
  return trimmed;
}

function envString(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const value = env[key];
  return value === undefined || value === "" ? undefined : value;
}

function asObject(value: unknown, field: string): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new ConfigError(`${field} must be an object`);
  }
  return value as Record<string, unknown>;
}

function asString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new ConfigError(`${field} must be a string`);
  }
  return value;
}

function toInteger(value: unknown, field: string): number {
  const parsed =
    typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isInteger(parsed)) {
    throw new ConfigError(`${field} must be an integer (got ${JSON.stringify(value)})`);
  }
  return parsed;
}

function toBoolean(value: unknown, field: string): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.toLowerCase();
    if (["1", "true", "yes", "on"].includes(normalized)) return true;
    if (["0", "false", "no", "off"].includes(normalized)) return false;
  }
  throw new ConfigError(`${field} must be a boolean`);
}
