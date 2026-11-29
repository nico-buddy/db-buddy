import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { listProfiles, removeDatabase, removeProfile } from "../../src/config/edit";
import { ConfigError } from "../../src/errors";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dbb-edit-"));
  tempDirs.push(dir);
  return dir;
}

function writeConfig(dir: string, config: unknown): string {
  const file = path.join(dir, "dbb.config.json");
  fs.writeFileSync(file, JSON.stringify(config, null, 2), "utf8");
  return file;
}

function readConfig(file: string): any {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("removeDatabase", () => {
  test("removes a non-default database and keeps the default", () => {
    const file = writeConfig(tempDir(), {
      profiles: {
        dev: { user: "u", defaultDatabase: "crm", databases: ["crm", "oa"] },
      },
    });

    const result = removeDatabase(file, "dev", "oa");

    expect(result.remainingDatabases).toEqual(["crm"]);
    expect(result.defaultDatabase).toBe("crm");
    const saved = readConfig(file);
    expect(saved.profiles.dev.databases).toEqual(["crm"]);
    expect(saved.profiles.dev.defaultDatabase).toBe("crm");
  });

  test("switches the default when the default database is removed", () => {
    const file = writeConfig(tempDir(), {
      profiles: {
        dev: { defaultDatabase: "crm", databases: ["crm", "oa"] },
      },
    });

    const result = removeDatabase(file, "dev", "crm");

    expect(result.remainingDatabases).toEqual(["oa"]);
    expect(result.defaultDatabase).toBe("oa");
    expect(readConfig(file).profiles.dev.defaultDatabase).toBe("oa");
  });

  test("clears the default when the last database is removed", () => {
    const file = writeConfig(tempDir(), {
      profiles: {
        dev: { defaultDatabase: "crm", databases: ["crm"] },
      },
    });

    const result = removeDatabase(file, "dev", "crm");

    expect(result.remainingDatabases).toEqual([]);
    expect(result.defaultDatabase).toBeNull();
    const saved = readConfig(file);
    expect(saved.profiles.dev.databases).toEqual([]);
    expect(saved.profiles.dev.defaultDatabase).toBeUndefined();
  });

  test("handles an implicit allow-list (databases omitted)", () => {
    const file = writeConfig(tempDir(), {
      profiles: {
        dev: { defaultDatabase: "crm" },
      },
    });

    removeDatabase(file, "dev", "crm");

    const saved = readConfig(file);
    expect(saved.profiles.dev.databases).toEqual([]);
    expect(saved.profiles.dev.defaultDatabase).toBeUndefined();
  });

  test("rejects removal from a wildcard profile", () => {
    const file = writeConfig(tempDir(), {
      profiles: { dev: { databases: "*" } },
    });

    expect(() => removeDatabase(file, "dev", "crm")).toThrow(/explicit list/);
  });

  test("rejects a database that is not in the allow-list", () => {
    const file = writeConfig(tempDir(), {
      profiles: { dev: { defaultDatabase: "crm", databases: ["crm"] } },
    });

    expect(() => removeDatabase(file, "dev", "oa")).toThrow(ConfigError);
    expect(readConfig(file).profiles.dev.databases).toEqual(["crm"]);
  });

  test("rejects an unknown profile", () => {
    const file = writeConfig(tempDir(), { profiles: {} });
    expect(() => removeDatabase(file, "missing", "crm")).toThrow(/Unknown profile/);
  });
});

describe("listProfiles", () => {
  test("lists profiles sorted, marks the default and never exposes passwords", () => {
    const file = writeConfig(tempDir(), {
      defaultProfile: "dev",
      profiles: {
        prod: {
          host: "prod-db",
          port: 3307,
          user: "readonly",
          password: "prod-secret",
          defaultDatabase: "crm",
          databases: ["crm", "pim"],
          ssl: true,
        },
        dev: {
          user: "dev-user",
          password: "dev-secret",
          defaultDatabase: "crm_dev",
        },
      },
    });

    const result = listProfiles(file);

    expect(result.defaultProfile).toBe("dev");
    expect(result.profiles.map((profile) => profile.name)).toEqual(["dev", "prod"]);

    const dev = result.profiles[0];
    expect(dev).toMatchObject({
      name: "dev",
      host: null,
      port: 3306,
      user: "dev-user",
      defaultDatabase: "crm_dev",
      databases: ["crm_dev"],
      ssl: false,
      default: true,
    });

    const prod = result.profiles[1];
    expect(prod).toMatchObject({
      name: "prod",
      host: "prod-db",
      port: 3307,
      defaultDatabase: "crm",
      databases: ["crm", "pim"],
      ssl: true,
      default: false,
    });

    expect(JSON.stringify(result)).not.toContain("prod-secret");
    expect(JSON.stringify(result)).not.toContain("dev-secret");
    expect(JSON.stringify(result)).not.toContain("password");
  });

  test("reports ssl:false for enabled:false and parses numeric-string ports", () => {
    const file = writeConfig(tempDir(), {
      profiles: {
        dev: {
          user: "u",
          port: "3307",
          defaultDatabase: "crm",
          ssl: { enabled: false },
        },
        prod: {
          user: "u",
          port: 3308,
          defaultDatabase: "crm",
          ssl: { enabled: true, rejectUnauthorized: true },
        },
      },
    });

    const result = listProfiles(file);

    expect(result.profiles[0]).toMatchObject({ name: "dev", port: 3307, ssl: false });
    expect(result.profiles[1]).toMatchObject({ name: "prod", port: 3308, ssl: true });
  });

  test("preserves a wildcard allow-list", () => {
    const file = writeConfig(tempDir(), {
      profiles: {
        dev: { user: "u", defaultDatabase: "crm", databases: "*" },
      },
    });

    const result = listProfiles(file);

    expect(result.profiles[0].databases).toBe("*");
    expect(result.defaultProfile).toBeNull();
  });
});

describe("removeProfile", () => {
  test("moves the default to the first remaining profile", () => {
    const file = writeConfig(tempDir(), {
      defaultProfile: "dev",
      profiles: {
        dev: { user: "dev" },
        prod: { user: "prod" },
      },
    });

    const result = removeProfile(file, "dev");

    expect(result.remainingProfiles).toEqual(["prod"]);
    expect(result.defaultProfile).toBe("prod");
    expect(readConfig(file).defaultProfile).toBe("prod");
  });

  test("clears the default when the last profile is removed", () => {
    const file = writeConfig(tempDir(), {
      defaultProfile: "dev",
      profiles: { dev: { user: "dev" } },
    });

    const result = removeProfile(file, "dev");

    expect(result.remainingProfiles).toEqual([]);
    expect(result.defaultProfile).toBeNull();
    const saved = readConfig(file);
    expect(saved.profiles).toEqual({});
    expect(saved.defaultProfile).toBeUndefined();
  });

  test("repairs a dangling default when removing another profile", () => {
    const file = writeConfig(tempDir(), {
      defaultProfile: "ghost",
      profiles: {
        dev: { user: "dev" },
        prod: { user: "prod" },
      },
    });

    const result = removeProfile(file, "dev");

    expect(result.remainingProfiles).toEqual(["prod"]);
    expect(result.defaultProfile).toBe("prod");
    expect(readConfig(file).defaultProfile).toBe("prod");
  });

  test("rejects an unknown profile", () => {
    const file = writeConfig(tempDir(), { profiles: {} });
    expect(() => removeProfile(file, "missing")).toThrow(/Unknown profile/);
  });
});
