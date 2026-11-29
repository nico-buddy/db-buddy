import { runExplain, runQuery } from "../../src/executor/query-runner";
import { FakeDb, result } from "../helpers/fake-db";

const options = {
  timeoutMs: 1000,
  maxLimit: 10,
  maxRowBytes: 1024,
  maxTotalBytes: 1024 * 1024,
};

describe("runQuery", () => {
  test("returns rows, columns and rowCount", async () => {
    const db = new FakeDb(() =>
      result([{ id: 1 }, { id: 2 }], [{ name: "id", type: "INT" }])
    );

    const queryResult = await runQuery(db, "SELECT id FROM users LIMIT 10", options);

    expect(queryResult.rowCount).toBe(2);
    expect(queryResult.truncated).toBe(false);
    expect(queryResult.columns).toEqual([{ name: "id", type: "INT" }]);
    expect(db.queries).toEqual(["SELECT id FROM users LIMIT 10"]);
  });

  test("enforces maxLimit as a defensive backstop", async () => {
    const db = new FakeDb(() => result([{ id: 1 }, { id: 2 }, { id: 3 }]));
    const queryResult = await runQuery(db, "SELECT id FROM users", {
      ...options,
      maxLimit: 2,
    });

    expect(queryResult.rowCount).toBe(2);
    expect(queryResult.truncated).toBe(true);
  });

  test("enforces maxTotalBytes across rows", async () => {
    const db = new FakeDb(() =>
      result(
        [
          { payload: "x".repeat(10) },
          { payload: "y".repeat(10) },
          { payload: "z".repeat(10) },
        ],
        [{ name: "payload", type: "VARCHAR" }]
      )
    );

    const queryResult = await runQuery(db, "SELECT payload FROM users", {
      ...options,
      maxTotalBytes: 25,
    });

    expect(queryResult.rowCount).toBe(2);
    expect(queryResult.rows).toEqual([
      { payload: "x".repeat(10) },
      { payload: "y".repeat(10) },
    ]);
    expect(queryResult.truncated).toBe(true);
  });

  test("truncates oversized cells with an explicit marker", async () => {
    const db = new FakeDb(() =>
      result([{ id: 1, payload: "x".repeat(2048) }], [
        { name: "id", type: "INT" },
        { name: "payload", type: "VARCHAR" },
      ])
    );

    const queryResult = await runQuery(db, "SELECT id, payload FROM users", options);

    expect(queryResult.rows[0].payload).toBe("[TRUNCATED]");
    expect(queryResult.truncated).toBe(true);
  });

  test("propagates database errors", async () => {
    const db = new FakeDb(() => {
      throw new Error("boom");
    });

    await expect(runQuery(db, "SELECT 1", options)).rejects.toThrow("boom");
  });
});

describe("runExplain", () => {
  test("executes EXPLAIN and returns the plan rows", async () => {
    const db = new FakeDb(() =>
      result([{ type: "ALL", rows: 100, Extra: "Using where" }], [
        { name: "type", type: "VARCHAR" },
        { name: "rows", type: "BIGINT" },
      ])
    );

    const plan = await runExplain(db, "SELECT * FROM users LIMIT 10", 500);

    expect(db.queries).toEqual(["EXPLAIN SELECT * FROM users LIMIT 10"]);
    expect(plan.rows[0].type).toBe("ALL");
    expect(plan.columns.map((column) => column.name)).toEqual(["type", "rows"]);
  });
});
