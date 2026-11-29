import { GuardRejectError } from "../../src/errors";
import { parseSQL } from "../../src/guard/parser";
import {
  normalizeSql,
  rewriteLimitIfNeeded,
  type LimitPolicy,
} from "../../src/guard/safety-rewriter";

const policy: LimitPolicy = { defaultLimit: 1000, maxLimit: 10000 };

function rewrite(sql: string, custom: LimitPolicy = policy) {
  const { ast } = parseSQL(sql);
  return rewriteLimitIfNeeded(sql, ast, custom);
}

describe("normalizeSql", () => {
  test("drops trailing semicolons and whitespace", () => {
    expect(normalizeSql("SELECT 1;  ")).toBe("SELECT 1");
    expect(normalizeSql("SELECT 1;;")).toBe("SELECT 1");
  });

  test("keeps the query body untouched", () => {
    expect(normalizeSql("SELECT * FROM t WHERE x = ';'")).toBe(
      "SELECT * FROM t WHERE x = ';'"
    );
  });
});

describe("rewriteLimitIfNeeded", () => {
  test("injects the default LIMIT when absent", () => {
    const result = rewrite("SELECT * FROM users");
    expect(result.sql).toBe("SELECT * FROM users LIMIT 1000");
    expect(result.limitApplied).toBe(1000);
  });

  test("injects LIMIT without leaving a trailing semicolon", () => {
    const result = rewrite("SELECT * FROM users;");
    expect(result.sql).toBe("SELECT * FROM users LIMIT 1000");
    expect(result.sql).not.toContain(";");
  });

  test("keeps an existing small LIMIT", () => {
    const result = rewrite("SELECT * FROM users LIMIT 5");
    expect(result.sql).toBe("SELECT * FROM users LIMIT 5");
    expect(result.limitApplied).toBe(5);
  });

  test("does not duplicate an existing LIMIT after a semicolon", () => {
    const result = rewrite("SELECT * FROM users LIMIT 5;");
    expect(result.sql.match(/LIMIT/gi)).toHaveLength(1);
    expect(result.limitApplied).toBe(5);
  });

  test("does not duplicate an existing UNION LIMIT", () => {
    const result = rewrite("SELECT 1 UNION SELECT 2 AS x LIMIT 1");
    expect(result.sql.match(/LIMIT/gi)).toHaveLength(1);
    expect(result.limitApplied).toBe(1);
  });

  test("caps a UNION LIMIT through AST serialization", () => {
    const result = rewrite("SELECT 1 UNION SELECT 2 AS x LIMIT 50000");
    expect(result.sql.match(/LIMIT/gi)).toHaveLength(1);
    expect(result.limitApplied).toBe(10000);
    expect(result.sql).toContain("LIMIT 10000");
  });

  test("injects LIMIT on a UNION without one", () => {
    const result = rewrite("SELECT 1 UNION SELECT 2");
    expect(result.sql).toContain("LIMIT 1000");
    expect(result.limitApplied).toBe(1000);
  });

  test("caps a LIMIT above maxLimit", () => {
    const result = rewrite("SELECT * FROM users LIMIT 50000");
    expect(result.limitApplied).toBe(10000);
    expect(result.sql).toContain("LIMIT 10000");
  });

  test("rejects an optimizer hint when the LIMIT must be capped", () => {
    expect(() =>
      rewrite("SELECT /*+ MAX_EXECUTION_TIME(1) */ * FROM users LIMIT 50000")
    ).toThrow(/Optimizer hints/);
  });

  test("rejects an optimizer hint when a trailing comment forces serialization", () => {
    expect(() =>
      rewrite("SELECT /*+ MAX_EXECUTION_TIME(1) */ * FROM users /* note */")
    ).toThrow(/Optimizer hints/);
  });

  test("keeps an optimizer hint when no rewrite is needed", () => {
    const sql = "SELECT /*+ MAX_EXECUTION_TIME(1) */ * FROM users LIMIT 5";
    expect(rewrite(sql).sql).toBe(sql);
  });

  test("keeps an optimizer hint when only appending a LIMIT", () => {
    const sql = "SELECT /*+ MAX_EXECUTION_TIME(1) */ * FROM users";
    expect(rewrite(sql).sql).toBe(`${sql} LIMIT 1000`);
  });

  test("caps the count in LIMIT offset,count without changing the offset", () => {
    const result = rewrite("SELECT * FROM users LIMIT 5, 50000");
    expect(result.limitApplied).toBe(10000);
    expect(result.sql).toContain("LIMIT 5, 10000");
  });

  test("keeps a large offset with a small count unchanged", () => {
    const result = rewrite("SELECT * FROM users LIMIT 50000, 10");
    expect(result.sql).toContain("LIMIT 50000, 10");
    expect(result.limitApplied).toBe(10);
  });

  test("keeps LIMIT count OFFSET offset unchanged when under the cap", () => {
    const result = rewrite("SELECT * FROM users LIMIT 20 OFFSET 5");
    expect(result.sql).toContain("LIMIT 20 OFFSET 5");
    expect(result.limitApplied).toBe(20);
  });

  test("handles LIMIT 0", () => {
    const result = rewrite("SELECT * FROM users LIMIT 0");
    expect(result.limitApplied).toBe(0);
  });

  test("handles a trailing comment without producing invalid SQL", () => {
    const result = rewrite("SELECT * FROM users -- trailing note");
    expect(result.sql.toUpperCase()).toContain("LIMIT 1000");
  });

  test("honors a custom default and max", () => {
    const result = rewrite("SELECT * FROM users LIMIT 400", {
      defaultLimit: 50,
      maxLimit: 100,
    });
    expect(result.limitApplied).toBe(100);
    expect(result.sql).toContain("LIMIT 100");
  });

  test("rejects a non-numeric LIMIT expression", () => {
    expect(() => rewrite("SELECT * FROM users LIMIT @n")).toThrow(GuardRejectError);
  });
});
