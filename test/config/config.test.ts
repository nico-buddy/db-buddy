import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  assertDatabaseAllowed,
  loadConfig,
  type LoadConfigOptions,
} from "../../src/config/config";
import { ConfigError, GuardRejectError } from "../../src/errors";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dbb-config-"));
  tempDirs.push(dir);
  return dir;
}

function writeConfig(dir: string, config: unknown): string {
  const file = path.join(dir, "dbb.config.json");
  fs.writeFileSync(file, JSON.stringify(config), "utf8");
  return file;
}

function options(dir: string, env: NodeJS.ProcessEnv = {}): LoadConfigOptions {
  return { env, cwd: dir, homeDir: dir, platform: "linux" };
}

const credentials = {
  DBB_USER: "user",
  DBB_PASSWORD: "pass",
  DBB_DATABASE: "crm",
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("loadConfig", () => {
  test("builds an implicit profile from environment variables", () => {
    const cfg = loadConfig({}, options(tempDir(), credentials));

    expect(cfg.profile.name).toBe("default");
    expect(cfg.profile.user).toBe("user");
    expect(cfg.profile.password).toBe("pass");
    expect(cfg.profile.defaultDatabase).toBe("crm");
    expect(cfg.profile.allowedDatabases).toEqual(["crm"]);
    expect(cfg.configPath).toBeNull();
  });

  test("supports legacy MYSQL_* variables", () => {
    const cfg = loadConfig(
      {},
      options(tempDir(), {
        MYSQL_USER: "legacy",
        MYSQL_PASSWORD: "legacy-pass",
        MYSQL_DATABASE: "legacy-db",
        MYSQL_HOST: "legacy-host",
      })
    );

    expect(cfg.profile.user).toBe("legacy");
    expect(cfg.profile.host).toBe("legacy-host");
    expect(cfg.profile.defaultDatabase).toBe("legacy-db");
    expect(cfg.profile.allowedDatabases).toEqual(["legacy-db"]);
  });

  test("throws when the user is missing", () => {
    expect(() => loadConfig({}, options(tempDir()))).toThrow(/Missing MySQL user/);
  });

  test("loads a named profile from dbb.config.json", () => {
    const dir = tempDir();
    const file = writeConfig(dir, {
      defaultProfile: "dev",
      profiles: {
        dev: {
          host: "db.local",
          port: 3307,
          user: "dev-user",
          password: "dev-pass",
          defaultDatabase: "crm",
          databases: ["crm", "oa"],
        },
        prod: {
          host: "prod.local",
          user: "prod-user",
          password: "prod-pass",
          defaultDatabase: "crm",
          databases: "*",
        },
      },
    });

    const cfg = loadConfig({}, options(dir));
    expect(cfg.configPath).toBe(file);
    expect(cfg.profile.name).toBe("dev");
    expect(cfg.profile.host).toBe("db.local");
    expect(cfg.profile.port).toBe(3307);
    expect(cfg.profile.allowedDatabases).toEqual(["crm", "oa"]);
  });

  test("requires an explicit profile when configured to", () => {
    const dir = tempDir();
    writeConfig(dir, {
      defaultProfile: "dev",
      profiles: {
        dev: { user: "dev", password: "dev", defaultDatabase: "crm" },
        prod: { user: "prod", password: "prod", defaultDatabase: "crm" },
      },
    });
    const strict = { ...options(dir), requireExplicitProfile: true };

    expect(() => loadConfig({}, strict)).toThrow(/No profile specified/);
    expect(() => loadConfig({}, strict)).toThrow(/dev, prod/);

    const viaFlag = loadConfig({ profile: "prod" }, strict);
    expect(viaFlag.profile.name).toBe("prod");

    const viaEnv = loadConfig(
      {},
      { ...options(dir, { DBB_PROFILE: "dev" }), requireExplicitProfile: true }
    );
    expect(viaEnv.profile.name).toBe("dev");
  });

  test("allows env-only credentials without an explicit profile", () => {
    const cfg = loadConfig(
      {},
      { ...options(tempDir(), credentials), requireExplicitProfile: true }
    );

    expect(cfg.profile.name).toBe("default");
  });

  test("selects a profile via CLI override", () => {
    const dir = tempDir();
    writeConfig(dir, {
      defaultProfile: "dev",
      profiles: {
        dev: { user: "dev", password: "dev", defaultDatabase: "crm" },
        prod: { user: "prod", password: "prod", defaultDatabase: "crm", databases: "*" },
      },
    });

    const cfg = loadConfig({ profile: "prod" }, options(dir));
    expect(cfg.profile.name).toBe("prod");
    expect(cfg.profile.allowedDatabases).toBe("*");
  });

  test("selects a profile via DBB_PROFILE", () => {
    const dir = tempDir();
    writeConfig(dir, {
      defaultProfile: "dev",
      profiles: {
        dev: { user: "dev", password: "dev", defaultDatabase: "crm" },
        prod: { user: "prod", password: "prod", defaultDatabase: "crm" },
      },
    });

    const cfg = loadConfig({}, options(dir, { DBB_PROFILE: "prod" }));
    expect(cfg.profile.name).toBe("prod");
  });

  test("enables TLS with certificate verification by default", () => {
    const dir = tempDir();
    writeConfig(dir, {
      profiles: {
        dev: { user: "dev", password: "dev", defaultDatabase: "crm", ssl: true },
      },
    });

    const cfg = loadConfig({}, options(dir));

    expect(cfg.profile.ssl).toEqual({ rejectUnauthorized: true });
  });

  test("reads TLS files relative to the config file", () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "ca.pem"), "CA DATA", "utf8");
    fs.writeFileSync(path.join(dir, "cert.pem"), "CERT DATA", "utf8");
    fs.writeFileSync(path.join(dir, "key.pem"), "KEY DATA", "utf8");
    writeConfig(dir, {
      profiles: {
        dev: {
          user: "dev",
          password: "dev",
          defaultDatabase: "crm",
          ssl: {
            ca: "ca.pem",
            cert: "cert.pem",
            key: "key.pem",
            rejectUnauthorized: false,
          },
        },
      },
    });

    const cfg = loadConfig({}, options(dir));

    expect(cfg.profile.ssl).toEqual({
      ca: "CA DATA",
      cert: "CERT DATA",
      key: "KEY DATA",
      rejectUnauthorized: false,
    });
  });

  test("supports TLS from environment variables", () => {
    const dir = tempDir();
    const caPath = path.join(dir, "ca.pem");
    fs.writeFileSync(caPath, "ENV CA", "utf8");

    const cfg = loadConfig(
      {},
      options(dir, {
        ...credentials,
        DBB_SSL: "true",
        DBB_SSL_CA: caPath,
      })
    );

    expect(cfg.profile.ssl).toEqual({ ca: "ENV CA", rejectUnauthorized: true });
  });

  test("rejects an invalid ssl config", () => {
    const dir = tempDir();
    writeConfig(dir, {
      profiles: {
        dev: { user: "dev", password: "dev", ssl: "yes" },
      },
    });

    expect(() => loadConfig({}, options(dir))).toThrow(/ssl must be/);
  });

  test("treats DBB_SSL=false as an explicit opt-out", () => {
    const dir = tempDir();
    writeConfig(dir, {
      profiles: {
        dev: { user: "dev", password: "dev", ssl: true },
      },
    });

    const cfg = loadConfig({}, options(dir, { DBB_SSL: "false" }));

    expect(cfg.profile.ssl).toBeNull();
  });

  test("rejects an unknown profile", () => {
    const dir = tempDir();
    writeConfig(dir, {
      profiles: {
        dev: { user: "dev", password: "dev", defaultDatabase: "crm" },
      },
    });

    expect(() => loadConfig({ profile: "missing" }, options(dir))).toThrow(
      /Unknown profile/
    );
  });

  test("resolves passwordEnv", () => {
    const dir = tempDir();
    writeConfig(dir, {
      defaultProfile: "dev",
      profiles: {
        dev: {
          user: "dev",
          passwordEnv: "DEV_PASSWORD",
          defaultDatabase: "crm",
        },
      },
    });

    const cfg = loadConfig({}, options(dir, { DEV_PASSWORD: "from-env" }));
    expect(cfg.profile.password).toBe("from-env");
  });

  test("fails when passwordEnv is not set and no password fallback exists", () => {
    const dir = tempDir();
    writeConfig(dir, {
      defaultProfile: "dev",
      profiles: {
        dev: {
          user: "dev",
          passwordEnv: "DEV_PASSWORD",
          defaultDatabase: "crm",
        },
      },
    });

    expect(() => loadConfig({}, options(dir))).toThrow(/DEV_PASSWORD/);
  });

  test("falls back to DBB_PASSWORD when passwordEnv is unset", () => {
    const dir = tempDir();
    writeConfig(dir, {
      defaultProfile: "dev",
      profiles: {
        dev: {
          user: "dev",
          passwordEnv: "DEV_PASSWORD",
          defaultDatabase: "crm",
        },
      },
    });

    const cfg = loadConfig({}, options(dir, { DBB_PASSWORD: "fallback" }));
    expect(cfg.profile.password).toBe("fallback");
  });

  test("--db selects an allowed database", () => {
    const dir = tempDir();
    writeConfig(dir, {
      defaultProfile: "dev",
      profiles: {
        dev: {
          user: "dev",
          password: "dev",
          defaultDatabase: "crm",
          databases: ["crm", "oa"],
        },
      },
    });

    const cfg = loadConfig({ db: "oa" }, options(dir));
    expect(cfg.profile.defaultDatabase).toBe("oa");
    expect(() => assertDatabaseAllowed(cfg.profile, "oa")).not.toThrow();
  });

  test("rejects a database outside the allow-list", () => {
    const dir = tempDir();
    writeConfig(dir, {
      defaultProfile: "dev",
      profiles: {
        dev: {
          user: "dev",
          password: "dev",
          defaultDatabase: "crm",
          databases: ["crm"],
        },
      },
    });

    const cfg = loadConfig({ db: "oa" }, options(dir));
    expect(() => assertDatabaseAllowed(cfg.profile, "oa")).toThrow(GuardRejectError);
  });

  test("--db outside the allow-list is not made allowed by omission", () => {
    const dir = tempDir();
    writeConfig(dir, {
      defaultProfile: "dev",
      profiles: {
        dev: { user: "dev", password: "dev", defaultDatabase: "crm" },
      },
    });

    const cfg = loadConfig({ db: "oa" }, options(dir));
    expect(cfg.profile.allowedDatabases).toEqual(["crm"]);
    expect(() => assertDatabaseAllowed(cfg.profile, "oa")).toThrow(GuardRejectError);
  });

  test("--db cannot override DBB_DATABASE in env-only mode", () => {
    const cfg = loadConfig({ db: "oa" }, options(tempDir(), credentials));

    expect(cfg.profile.defaultDatabase).toBe("oa");
    expect(cfg.profile.allowedDatabases).toEqual(["crm"]);
    expect(() => assertDatabaseAllowed(cfg.profile, "oa")).toThrow(GuardRejectError);
  });

  test("--db works in env-only mode when no database is configured", () => {
    const cfg = loadConfig(
      { db: "oa" },
      options(tempDir(), { DBB_USER: "user", DBB_PASSWORD: "pass" })
    );

    expect(cfg.profile.defaultDatabase).toBe("oa");
    expect(cfg.profile.allowedDatabases).toEqual(["oa"]);
  });

  test("--db works for a profile without a default database or allow-list", () => {
    const dir = tempDir();
    writeConfig(dir, {
      defaultProfile: "dev",
      profiles: {
        dev: { user: "dev", password: "dev" },
      },
    });

    const cfg = loadConfig({ db: "oa" }, options(dir));
    expect(cfg.profile.defaultDatabase).toBe("oa");
    expect(cfg.profile.allowedDatabases).toEqual(["oa"]);
  });

  test("rejects a default database that is not in its allow-list", () => {
    const dir = tempDir();
    writeConfig(dir, {
      defaultProfile: "dev",
      profiles: {
        dev: {
          user: "dev",
          password: "dev",
          defaultDatabase: "crm",
          databases: ["oa"],
        },
      },
    });

    expect(() => loadConfig({}, options(dir))).toThrow(/not in its databases allow-list/);
  });

  test("environment host overrides the profile host", () => {
    const dir = tempDir();
    writeConfig(dir, {
      defaultProfile: "dev",
      profiles: {
        dev: { host: "file-host", user: "dev", password: "dev", defaultDatabase: "crm" },
      },
    });

    const cfg = loadConfig({}, options(dir, { DBB_HOST: "env-host" }));
    expect(cfg.profile.host).toBe("env-host");
  });

  test("applies guard defaults and environment overrides", () => {
    const cfg = loadConfig(
      {},
      options(tempDir(), {
        ...credentials,
        DBB_DEFAULT_LIMIT: "50",
        DBB_MAX_LIMIT: "100",
        DBB_FULL_SCAN_ROW_THRESHOLD: "200",
        DBB_MAX_TOTAL_BYTES: "4096",
        DBB_PRE_EXPLAIN: "false",
      })
    );

    expect(cfg.guard.defaultLimit).toBe(50);
    expect(cfg.guard.maxLimit).toBe(100);
    expect(cfg.guard.fullScanRowThreshold).toBe(200);
    expect(cfg.guard.maxTotalBytes).toBe(4096);
    expect(cfg.guard.preExplain).toBe(false);
  });

  test("applies --limit and --timeout overrides", () => {
    const cfg = loadConfig(
      { limit: 25, timeout: 1234 },
      options(tempDir(), credentials)
    );

    expect(cfg.guard.defaultLimit).toBe(25);
    expect(cfg.guard.queryTimeoutMs).toBe(1234);
  });

  test("rejects an invalid output format", () => {
    expect(() =>
      loadConfig({}, options(tempDir(), { ...credentials, DBB_FORMAT: "xml" }))
    ).toThrow(/output.format/);
  });

  test("a CLI audit log enables auditing even when the config disables it", () => {
    const dir = tempDir();
    writeConfig(dir, {
      audit: { enabled: false, path: "ignored.jsonl" },
    });

    const cfg = loadConfig(
      { auditLog: "override.jsonl" },
      options(dir, credentials)
    );

    expect(cfg.audit).toEqual({ enabled: true, path: "override.jsonl" });
  });

  test("discovers a project-local config file", () => {
    const dir = tempDir();
    writeConfig(dir, { guard: { defaultLimit: 12 } });

    const cfg = loadConfig({}, options(dir, credentials));
    expect(cfg.configPath).toBe(path.join(dir, "dbb.config.json"));
    expect(cfg.guard.defaultLimit).toBe(12);
  });

  test("throws when an explicit config file does not exist", () => {
    const dir = tempDir();
    expect(() =>
      loadConfig({ configPath: path.join(dir, "missing.json") }, options(dir, credentials))
    ).toThrow(ConfigError);
  });

  test("reads a user config when no project config exists", () => {
    const home = tempDir();
    const userDir = path.join(home, ".config", "dbb");
    fs.mkdirSync(userDir, { recursive: true });
    fs.writeFileSync(
      path.join(userDir, "config.json"),
      JSON.stringify({
        defaultProfile: "dev",
        profiles: {
          dev: { user: "dev", password: "dev", defaultDatabase: "crm" },
        },
      })
    );

    const cfg = loadConfig({}, {
      env: {},
      cwd: tempDir(),
      homeDir: home,
      platform: "linux",
    });
    expect(cfg.profile.name).toBe("dev");
    expect(cfg.configPath).toBe(path.join(userDir, "config.json"));
  });
});
