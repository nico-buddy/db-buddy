import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import type { Db } from "../../src/db";
import { runCli, type CliDeps } from "../../src/main";
import { FakeDb, result } from "../helpers/fake-db";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dbb-cli-"));
  tempDirs.push(dir);
  return dir;
}

function writeConfig(dir: string, config: unknown): void {
  fs.writeFileSync(path.join(dir, "dbb.config.json"), JSON.stringify(config), "utf8");
}

function capture(): { stream: NodeJS.WritableStream; text: () => string } {
  let text = "";
  const stream = new Writable({
    write(chunk: Buffer, _encoding: BufferEncoding, callback: () => void) {
      text += chunk.toString();
      callback();
    },
  });
  return { stream, text: () => text };
}

const credentials = {
  DBB_USER: "user",
  DBB_PASSWORD: "pass",
  DBB_DATABASE: "crm",
};

const profileConfig = {
  defaultProfile: "dev",
  profiles: {
    dev: {
      host: "127.0.0.1",
      port: 3306,
      user: "user",
      password: "pass",
      defaultDatabase: "crm",
      databases: ["crm", "oa"],
    },
  },
};

function makeRunner(
  dir: string,
  factory: (config: unknown, database: string | null) => Db,
  env: NodeJS.ProcessEnv = credentials
): { deps: CliDeps; out: ReturnType<typeof capture>; err: ReturnType<typeof capture> } {
  const out = capture();
  const err = capture();
  const deps: CliDeps = {
    stdout: out.stream,
    stderr: err.stream,
    stdin: Readable.from([]),
    stdoutIsTTY: false,
    stdinIsTTY: true,
    env,
    cwd: dir,
    homeDir: dir,
    platform: "linux",
    dbFactory: factory,
  };
  return { deps, out, err };
}

function createDb(): FakeDb {
  return new FakeDb((sql) => {
    if (sql.startsWith("EXPLAIN ")) {
      return result(
        [{ type: "const", rows: 1 }],
        [
          { name: "type", type: "VARCHAR" },
          { name: "rows", type: "BIGINT" },
        ]
      );
    }
    if (sql === "SHOW DATABASES") {
      return result([
        { Database: "crm" },
        { Database: "oa" },
        { Database: "mysql" },
      ]);
    }
    if (sql === "SHOW TABLES") {
      return result([{ Tables_in_crm: "users" }]);
    }
    if (sql.startsWith("DESCRIBE ")) {
      return result(
        [{ Field: "id", Type: "int", Null: "NO", Key: "PRI", Default: null, Extra: "" }],
        [
          { name: "Field", type: "VARCHAR" },
          { name: "Type", type: "VARCHAR" },
          { name: "Null", type: "VARCHAR" },
          { name: "Key", type: "VARCHAR" },
          { name: "Default", type: "VARCHAR" },
          { name: "Extra", type: "VARCHAR" },
        ]
      );
    }
    if (sql.startsWith("SELECT VERSION()")) {
      return result([{ version: "8.0.36", current_user_name: "user@%" }]);
    }
    return result([{ n: 1 }], [{ name: "n", type: "INT" }]);
  });
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("runCli", () => {
  test("prints help without loading config", async () => {
    const { deps, out } = makeRunner(tempDir(), () => createDb(), {});
    const code = await runCli(["--help"], deps);

    expect(code).toBe(0);
    expect(out.text()).toContain("Usage:");
    expect(out.text()).toContain("dbb query");
  });

  test("prints the version", async () => {
    const { deps, out } = makeRunner(tempDir(), () => createDb(), {});
    const code = await runCli(["--version"], deps);

    expect(code).toBe(0);
    expect(out.text().trim()).toBe("dbb 0.1.0");
  });

  test("runs a query once (plus the EXPLAIN pre-check)", async () => {
    const db = createDb();
    const { deps, out, err } = makeRunner(tempDir(), () => db);

    const code = await runCli(["query", "select 1", "--format", "json"], deps);

    expect(code).toBe(0);
    expect(err.text()).toBe("");

    const envelope = JSON.parse(out.text());
    expect(envelope.ok).toBe(true);
    expect(envelope.command).toBe("query");
    expect(envelope.profile).toBe("default");
    expect(envelope.database).toBe("crm");
    expect(envelope.estimatedRows).toBe(1);
    expect(envelope.rows).toEqual([{ n: 1 }]);

    const executed = db.queries.filter((sql) => !sql.startsWith("EXPLAIN "));
    expect(executed).toHaveLength(1);
    expect(executed[0].toLowerCase()).toContain("select 1 limit 1000");
  });

  test("returns exit code 3 and a JSON error for a guard rejection", async () => {
    const db = createDb();
    const { deps, out } = makeRunner(tempDir(), () => db);

    const code = await runCli(["query", "delete from users", "--format", "json"], deps);

    expect(code).toBe(3);
    const envelope = JSON.parse(out.text());
    expect(envelope.ok).toBe(false);
    expect(envelope.code).toBe("REJECTED");
    expect(db.queries).toHaveLength(0);
  });

  test("query rejects SHOW and points at the metadata commands", async () => {
    for (const sql of ["SHOW DATABASES", "SHOW TABLES LIKE 'u%'"]) {
      const dir = tempDir();
      writeConfig(dir, profileConfig);
      const db = createDb();
      const { deps, out } = makeRunner(dir, () => db, {});

      const code = await runCli(
        ["query", sql, "--profile", "dev", "--format", "json"],
        deps
      );

      expect(code).toBe(3);
      const envelope = JSON.parse(out.text());
      expect(envelope.code).toBe("REJECTED");
      expect(envelope.reason).toContain("dbb tables");
      expect(db.queries).toHaveLength(0);
    }
  });

  test("query rejects executable comments before executing", async () => {
    const db = createDb();
    const { deps, out } = makeRunner(tempDir(), () => db);

    const code = await runCli(
      [
        "query",
        "SELECT 1 /*!50000 ,SLEEP(5) */ FROM t LIMIT 1",
        "--format",
        "json",
      ],
      deps
    );

    expect(code).toBe(3);
    expect(JSON.parse(out.text()).code).toBe("REJECTED");
    expect(db.queries).toHaveLength(0);
  });

  test("--dry-run rewrites SQL without executing it", async () => {
    const db = createDb();
    const { deps, out } = makeRunner(tempDir(), () => db);

    const code = await runCli(
      ["query", "select * from users", "--dry-run", "--no-explain", "--format", "json"],
      deps
    );

    expect(code).toBe(0);
    const envelope = JSON.parse(out.text());
    expect(envelope.dryRun).toBe(true);
    expect(envelope.sql.toLowerCase()).toContain("limit 1000");
    expect(db.queries).toHaveLength(0);
  });

  test("rejects --db outside the configured allow-list", async () => {
    const dir = tempDir();
    writeConfig(dir, profileConfig);
    const { deps, out } = makeRunner(dir, () => createDb(), {});

    const code = await runCli(
      ["query", "select 1", "--profile", "dev", "--db", "secret", "--format", "json"],
      deps
    );

    expect(code).toBe(3);
    const envelope = JSON.parse(out.text());
    expect(envelope.code).toBe("REJECTED");
    expect(envelope.reason).toContain('Database "secret" is not allowed');
  });

  test("rejects a qualified table outside the allow-list", async () => {
    const dir = tempDir();
    writeConfig(dir, {
      defaultProfile: "dev",
      profiles: {
        dev: {
          user: "user",
          password: "pass",
          defaultDatabase: "crm",
          databases: ["crm"],
        },
      },
    });
    const { deps, out } = makeRunner(dir, () => createDb(), {});

    const code = await runCli(
      ["query", "select * from oa.users", "--profile", "dev", "--format", "json"],
      deps
    );

    expect(code).toBe(3);
    expect(JSON.parse(out.text()).code).toBe("REJECTED");
  });

  test("dbs lists only allowed databases", async () => {
    const dir = tempDir();
    writeConfig(dir, profileConfig);
    const { deps, out } = makeRunner(dir, () => createDb(), {});

    const code = await runCli(["dbs", "--profile", "dev", "--format", "json"], deps);

    expect(code).toBe(0);
    const envelope = JSON.parse(out.text());
    expect(envelope.databases).toEqual(["crm", "oa"]);
    expect(envelope.database).toBeNull();
  });

  test("tables lists tables from the selected database", async () => {
    const db = createDb();
    const { deps, out } = makeRunner(tempDir(), () => db);

    const code = await runCli(["tables", "--format", "json"], deps);

    expect(code).toBe(0);
    const envelope = JSON.parse(out.text());
    expect(envelope.rows).toEqual([{ table: "users" }]);
    expect(db.queries).toContain("SHOW TABLES");
  });

  test("describe accepts database.table and switches the target database", async () => {
    const dir = tempDir();
    writeConfig(dir, profileConfig);
    const db = createDb();
    let connectionDatabase: string | null | undefined;
    const { deps, out } = makeRunner(
      dir,
      (_config, database) => {
        connectionDatabase = database;
        return db;
      },
      {}
    );

    const code = await runCli(
      ["describe", "oa.users", "--profile", "dev", "--format", "json"],
      deps
    );

    expect(code).toBe(0);
    const envelope = JSON.parse(out.text());
    expect(envelope.database).toBe("oa");
    expect(envelope.sql).toBe("DESCRIBE `users`");
    expect(connectionDatabase).toBe("oa");
    expect(db.queries).toEqual(["DESCRIBE `users`"]);
  });

  test("doctor reports connection and default database status", async () => {
    const dir = tempDir();
    writeConfig(dir, profileConfig);
    const { deps, out } = makeRunner(dir, () => createDb(), {});

    const code = await runCli(["doctor", "--profile", "dev", "--format", "json"], deps);

    expect(code).toBe(0);
    const envelope = JSON.parse(out.text());
    expect(envelope.healthy).toBe(true);
    const statuses = Object.fromEntries(
      envelope.rows.map((row: { check: string; status: string }) => [row.check, row.status])
    );
    expect(statuses.connection).toBe("ok");
    expect(statuses["default database"]).toBe("ok");
    expect(statuses["database allow-list"]).toBe("ok");
    const connection = envelope.rows.find(
      (row: { check: string }) => row.check === "connection"
    );
    expect(connection.detail).toContain("8.0.36");
    expect(connection.detail).toContain("user@%");
  });

  test("doctor reports an unhealthy connection with exit code 1", async () => {
    const dir = tempDir();
    writeConfig(dir, profileConfig);
    const db = new FakeDb(() => {
      throw new Error("access denied");
    });
    const { deps, out } = makeRunner(dir, () => db, {});

    const code = await runCli(["doctor", "--profile", "dev", "--format", "json"], deps);

    expect(code).toBe(1);
    const envelope = JSON.parse(out.text());
    expect(envelope.ok).toBe(true);
    expect(envelope.healthy).toBe(false);
    const connection = envelope.rows.find(
      (row: { check: string }) => row.check === "connection"
    );
    expect(connection.status).toBe("fail");
  });

  test("returns exit code 2 for an unknown option", async () => {
    const { deps, out } = makeRunner(tempDir(), () => createDb(), {});

    const code = await runCli(
      ["query", "select 1", "--not-an-option", "--format", "json"],
      deps
    );

    expect(code).toBe(2);
    expect(JSON.parse(out.text()).code).toBe("USAGE");
  });

  test("returns exit code 2 when no database is selected for tables", async () => {
    const { deps, out } = makeRunner(tempDir(), () => createDb(), {
      DBB_USER: "user",
      DBB_PASSWORD: "pass",
    });

    const code = await runCli(["tables", "--format", "json"], deps);

    expect(code).toBe(2);
    expect(JSON.parse(out.text()).code).toBe("USAGE");
  });

  test("config path prints the active config file without opening a database", async () => {
    const dir = tempDir();
    const file = path.join(dir, "dbb.config.json");
    writeConfig(dir, profileConfig);
    const { deps, out } = makeRunner(
      dir,
      () => {
        throw new Error("database should not be opened");
      },
      {}
    );

    const code = await runCli(["config", "path", "--format", "json"], deps);

    expect(code).toBe(0);
    const envelope = JSON.parse(out.text());
    expect(envelope.action).toBe("path");
    expect(envelope.configPath).toBe(file);
  });

  test("profile list shows profiles without exposing passwords", async () => {
    const dir = tempDir();
    writeConfig(dir, profileConfig);
    const { deps, out } = makeRunner(
      dir,
      () => {
        throw new Error("database should not be opened");
      },
      {}
    );

    const code = await runCli(["profile", "list", "--format", "json"], deps);

    expect(code).toBe(0);
    const envelope = JSON.parse(out.text());
    expect(envelope.command).toBe("profile");
    expect(envelope.action).toBe("list");
    expect(envelope.defaultProfile).toBe("dev");
    expect(envelope.profiles).toEqual([
      {
        name: "dev",
        host: "127.0.0.1",
        port: 3306,
        user: "user",
        defaultDatabase: "crm",
        databases: ["crm", "oa"],
        ssl: false,
        default: true,
      },
    ]);
    expect(out.text()).not.toContain("pass");
  });

  test("requires an explicit profile when the config defines profiles", async () => {
    const dir = tempDir();
    writeConfig(dir, profileConfig);
    const { deps, out } = makeRunner(
      dir,
      () => {
        throw new Error("database should not be opened");
      },
      {}
    );

    const code = await runCli(["dbs", "--format", "json"], deps);

    expect(code).toBe(2);
    const envelope = JSON.parse(out.text());
    expect(envelope.code).toBe("CONFIG");
    expect(envelope.reason).toContain("No profile specified");
    expect(envelope.reason).toContain("dev");
    expect(envelope.reason).toContain("dbb profile list");
  });

  test("config remove-db removes a database from the allow-list", async () => {
    const dir = tempDir();
    writeConfig(dir, profileConfig);
    const { deps, out } = makeRunner(
      dir,
      () => {
        throw new Error("database should not be opened");
      },
      {}
    );

    const code = await runCli(
      ["config", "remove-db", "dev", "oa", "--format", "json"],
      deps
    );

    expect(code).toBe(0);
    const envelope = JSON.parse(out.text());
    expect(envelope.action).toBe("remove-db");
    expect(envelope.remainingDatabases).toEqual(["crm"]);
    expect(envelope.defaultDatabase).toBe("crm");

    const saved = JSON.parse(
      fs.readFileSync(path.join(dir, "dbb.config.json"), "utf8")
    );
    expect(saved.profiles.dev.databases).toEqual(["crm"]);
  });

  test("config remove-db switches the default when needed", async () => {
    const dir = tempDir();
    writeConfig(dir, profileConfig);
    const { deps, out } = makeRunner(
      dir,
      () => {
        throw new Error("database should not be opened");
      },
      {}
    );

    const code = await runCli(
      ["config", "remove-db", "dev", "crm", "--format", "json"],
      deps
    );

    expect(code).toBe(0);
    const envelope = JSON.parse(out.text());
    expect(envelope.remainingDatabases).toEqual(["oa"]);
    expect(envelope.defaultDatabase).toBe("oa");
  });

  test("config remove-profile updates the default profile", async () => {
    const dir = tempDir();
    writeConfig(dir, {
      defaultProfile: "dev",
      profiles: {
        dev: profileConfig.profiles.dev,
        prod: { host: "prod", user: "user", password: "pass", databases: "*" },
      },
    });
    const { deps, out } = makeRunner(
      dir,
      () => {
        throw new Error("database should not be opened");
      },
      {}
    );

    const code = await runCli(
      ["config", "remove-profile", "dev", "--format", "json"],
      deps
    );

    expect(code).toBe(0);
    const envelope = JSON.parse(out.text());
    expect(envelope.remainingProfiles).toEqual(["prod"]);
    expect(envelope.defaultProfile).toBe("prod");
  });

  test("config fails when no config file exists", async () => {
    const { deps, out } = makeRunner(
      tempDir(),
      () => {
        throw new Error("database should not be opened");
      },
      {}
    );

    const code = await runCli(["config", "path", "--format", "json"], deps);

    expect(code).toBe(2);
    expect(JSON.parse(out.text()).code).toBe("CONFIG");
  });

  test("config remove-db rejects a wildcard profile", async () => {
    const dir = tempDir();
    writeConfig(dir, {
      defaultProfile: "dev",
      profiles: { dev: { user: "u", password: "p", databases: "*" } },
    });
    const { deps, out } = makeRunner(
      dir,
      () => {
        throw new Error("database should not be opened");
      },
      {}
    );

    const code = await runCli(
      ["config", "remove-db", "dev", "crm", "--format", "json"],
      deps
    );

    expect(code).toBe(2);
    expect(JSON.parse(out.text()).reason).toContain("explicit list");
  });

  test("config rejects database options", async () => {
    const dir = tempDir();
    writeConfig(dir, profileConfig);
    const { deps, out } = makeRunner(
      dir,
      () => {
        throw new Error("database should not be opened");
      },
      {}
    );

    const code = await runCli(
      ["config", "remove-db", "dev", "oa", "--db", "crm", "--format", "json"],
      deps
    );

    expect(code).toBe(2);
    expect(JSON.parse(out.text()).code).toBe("USAGE");
  });
});
