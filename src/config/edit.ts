import fs from "node:fs";
import { ConfigError } from "../errors";

export interface RemoveDatabaseResult {
  configPath: string;
  profile: string;
  database: string;
  remainingDatabases: string[];
  defaultDatabase: string | null;
}

export interface RemoveProfileResult {
  configPath: string;
  profile: string;
  remainingProfiles: string[];
  defaultProfile: string | null;
}

export interface ProfileSummary {
  name: string;
  host: string | null;
  port: number | null;
  user: string | null;
  defaultDatabase: string | null;
  databases: string[] | "*";
  ssl: boolean;
  default: boolean;
}

export interface ListProfilesResult {
  configPath: string;
  defaultProfile: string | null;
  profiles: ProfileSummary[];
}

function displayPort(value: unknown): number | null {
  if (value === undefined || value === null) return 3306;
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim() !== "" && !Number.isNaN(Number(value))) {
    return Number(value);
  }
  return null;
}

/** Mirror resolveSslSettings: an object only disables TLS when enabled is false. */
function displaysSslEnabled(value: unknown): boolean {
  if (value === true) return true;
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  return (value as { enabled?: unknown }).enabled !== false;
}

export function listProfiles(configPath: string): ListProfilesResult {
  const config = readConfig(configPath);
  const profiles = requireProfiles(config);
  const defaultProfile =
    typeof config.defaultProfile === "string" ? config.defaultProfile : null;

  const summaries = Object.keys(profiles)
    .sort()
    .map((name): ProfileSummary => {
      const profile = profiles[name];
      if (profile === null || typeof profile !== "object" || Array.isArray(profile)) {
        throw new ConfigError(`profiles.${name} must be an object`);
      }

      const defaultDatabase =
        typeof profile.defaultDatabase === "string" ? profile.defaultDatabase : null;
      let databases: string[] | "*";
      if (profile.databases === "*") {
        databases = "*";
      } else if (Array.isArray(profile.databases)) {
        databases = profile.databases.filter(
          (item: unknown): item is string => typeof item === "string"
        );
      } else {
        databases = defaultDatabase ? [defaultDatabase] : [];
      }

      return {
        name,
        host: typeof profile.host === "string" ? profile.host : null,
        port: displayPort(profile.port),
        user: typeof profile.user === "string" ? profile.user : null,
        defaultDatabase,
        databases,
        ssl: displaysSslEnabled(profile.ssl),
        default: name === defaultProfile,
      };
    });

  return { configPath, defaultProfile, profiles: summaries };
}

export function removeDatabase(
  configPath: string,
  profileName: string,
  database: string
): RemoveDatabaseResult {
  const config = readConfig(configPath);
  const profile = requireProfile(config, profileName);
  const defaultDatabase =
    typeof profile.defaultDatabase === "string" ? profile.defaultDatabase : null;
  const databases = profile.databases;

  let remaining: string[];

  if (databases === "*") {
    throw new ConfigError(
      `Profile "${profileName}" allows all databases; replace "*" with an explicit list before removing one`
    );
  }

  if (databases === undefined) {
    if (defaultDatabase !== database) {
      throw new ConfigError(
        `Database "${database}" is not configured for profile "${profileName}"`
      );
    }
    remaining = [];
    delete profile.defaultDatabase;
    profile.databases = remaining;
  } else if (Array.isArray(databases)) {
    if (!databases.every((item) => typeof item === "string")) {
      throw new ConfigError(`profiles.${profileName}.databases must contain only strings`);
    }

    remaining = (databases as string[]).filter((item) => item !== database);
    if (remaining.length === databases.length) {
      throw new ConfigError(
        `Database "${database}" is not in the allow-list for profile "${profileName}"`
      );
    }

    profile.databases = remaining;
    if (defaultDatabase !== null && !remaining.includes(defaultDatabase)) {
      if (remaining.length > 0) {
        profile.defaultDatabase = remaining[0];
      } else {
        delete profile.defaultDatabase;
      }
    }
  } else {
    throw new ConfigError(
      `profiles.${profileName}.databases must be "*" or an array of strings`
    );
  }

  writeConfig(configPath, config);

  return {
    configPath,
    profile: profileName,
    database,
    remainingDatabases: remaining,
    defaultDatabase:
      typeof profile.defaultDatabase === "string" ? profile.defaultDatabase : null,
  };
}

export function removeProfile(
  configPath: string,
  profileName: string
): RemoveProfileResult {
  const config = readConfig(configPath);
  const profiles = requireProfiles(config);

  if (!Object.prototype.hasOwnProperty.call(profiles, profileName)) {
    throw new ConfigError(`Unknown profile "${profileName}"`);
  }

  delete profiles[profileName];

  const remainingProfiles = Object.keys(profiles);
  if (
    typeof config.defaultProfile === "string" &&
    !remainingProfiles.includes(config.defaultProfile)
  ) {
    if (remainingProfiles.length > 0) {
      config.defaultProfile = remainingProfiles[0];
    } else {
      delete config.defaultProfile;
    }
  }

  writeConfig(configPath, config);

  return {
    configPath,
    profile: profileName,
    remainingProfiles,
    defaultProfile:
      typeof config.defaultProfile === "string" ? config.defaultProfile : null,
  };
}

function readConfig(filePath: string): Record<string, any> {
  let raw: string;

  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (err) {
    throw new ConfigError(
      `Failed to read config file ${filePath}: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new ConfigError(
      `Failed to parse config file ${filePath}: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ConfigError(`Config file ${filePath} must contain a single JSON object`);
  }

  return parsed as Record<string, any>;
}

function writeConfig(filePath: string, config: Record<string, any>): void {
  let mode = 0o600;
  try {
    mode = fs.statSync(filePath).mode & 0o777;
  } catch {
    // keep the restrictive default
  }
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;

  try {
    fs.writeFileSync(tempPath, `${JSON.stringify(config, null, 2)}\n`, {
      encoding: "utf8",
      mode,
    });
    try {
      fs.chmodSync(tempPath, mode);
    } catch {
      // chmod is not meaningful on every platform/filesystem
    }
    fs.renameSync(tempPath, filePath);
  } catch (err) {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // ignore cleanup failures
    }
    throw new ConfigError(
      `Failed to write config file ${filePath}: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

function requireProfiles(config: Record<string, any>): Record<string, any> {
  const profiles = config.profiles;
  if (profiles === null || typeof profiles !== "object" || Array.isArray(profiles)) {
    throw new ConfigError("Config file has no profiles object");
  }
  return profiles;
}

function requireProfile(
  config: Record<string, any>,
  profileName: string
): Record<string, any> {
  const profiles = requireProfiles(config);
  const profile = profiles[profileName];
  if (profile === null || typeof profile !== "object" || Array.isArray(profile)) {
    throw new ConfigError(`Unknown profile "${profileName}"`);
  }
  return profile;
}
