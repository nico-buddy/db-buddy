jest.mock("mysql2/promise", () => ({
  __esModule: true,
  default: { createPool: jest.fn() },
}));

import mysql from "mysql2/promise";
import { createDb, type MysqlConnectionOptions } from "../../src/executor/connection";
import { QueryTimeoutError } from "../../src/errors";

const createPool = mysql.createPool as unknown as jest.Mock;

const options: MysqlConnectionOptions = {
  host: "localhost",
  port: 3306,
  user: "user",
  password: "pass",
  database: "crm",
  connectTimeoutMs: 1000,
  acquireTimeoutMs: 1000,
  poolSize: 1,
  queueLimit: 1,
  charset: "utf8mb4",
  ssl: null,
};

function makeConnection(query: jest.Mock) {
  return {
    query,
    release: jest.fn(),
    destroy: jest.fn(),
  };
}

function makePool(connection: ReturnType<typeof makeConnection>) {
  return {
    getConnection: jest.fn().mockResolvedValue(connection),
    end: jest.fn().mockResolvedValue(undefined),
  };
}

beforeEach(() => {
  createPool.mockReset();
});

describe("MysqlDb", () => {
  test("preserves DATE/DATETIME values as strings", () => {
    const connection = makeConnection(jest.fn());
    createPool.mockReturnValue(makePool(connection));

    createDb(options);

    expect(createPool.mock.calls[0][0]).toMatchObject({
      dateStrings: true,
      multipleStatements: false,
    });
  });

  test("passes TLS settings to the pool", () => {
    const connection = makeConnection(jest.fn());
    createPool.mockReturnValue(makePool(connection));
    const ssl = { ca: "CA", rejectUnauthorized: true };

    createDb({ ...options, ssl });

    expect(createPool.mock.calls[0][0]).toMatchObject({ ssl });
  });

  test("releases the connection after a successful query", async () => {
    const connection = makeConnection(
      jest.fn().mockResolvedValue([[{ n: 1 }], [{ name: "n", type: 3 }]])
    );
    createPool.mockReturnValue(makePool(connection));

    const db = createDb(options);
    const result = await db.query("SELECT 1");

    expect(result.rows).toEqual([{ n: 1 }]);
    expect(connection.release).toHaveBeenCalledTimes(1);
    expect(connection.destroy).not.toHaveBeenCalled();
  });

  test("destroys the connection when the query times out", async () => {
    const connection = makeConnection(
      jest.fn().mockRejectedValue(
        Object.assign(new Error("Query inactivity timeout"), {
          code: "PROTOCOL_SEQUENCE_TIMEOUT",
        })
      )
    );
    createPool.mockReturnValue(makePool(connection));

    const db = createDb(options);

    await expect(db.query("SELECT SLEEP(60)")).rejects.toBeInstanceOf(QueryTimeoutError);
    expect(connection.destroy).toHaveBeenCalledTimes(1);
    expect(connection.release).not.toHaveBeenCalled();
  });

  test("does not treat an unrelated message containing 'timeout' as a timeout", async () => {
    const error = Object.assign(
      new Error("Unknown column 'timeout' in 'field list'"),
      { code: "ER_BAD_FIELD_ERROR" }
    );
    const connection = makeConnection(jest.fn().mockRejectedValue(error));
    createPool.mockReturnValue(makePool(connection));

    const db = createDb(options);

    await expect(db.query("SELECT timeout FROM t")).rejects.toBe(error);
    expect(connection.destroy).not.toHaveBeenCalled();
    expect(connection.release).toHaveBeenCalledTimes(1);
  });
});
