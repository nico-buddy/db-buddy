import { GuardRejectError } from "../../src/errors";
import { runGuard, type GuardPolicy } from "../../src/guard/pipeline";

const policy: GuardPolicy = {
  defaultLimit: 1000,
  maxLimit: 10000,
  allowedDatabases: ["crm", "oa"],
};

describe("runGuard", () => {
  test("allows SELECT and injects LIMIT", () => {
    const result = runGuard("SELECT * FROM users", policy);
    expect(result.sql).toContain("LIMIT");
  });

  test("allows a SELECT ending with a semicolon", () => {
    const result = runGuard("SELECT * FROM users;", policy);
    expect(result.sql).toBe("SELECT * FROM users LIMIT 1000");
  });

  test("does not duplicate LIMIT in a UNION query", () => {
    const result = runGuard("SELECT 1 UNION SELECT 2 LIMIT 3", policy);
    expect(result.sql.match(/LIMIT/gi)).toHaveLength(1);
  });

  test("keeps a LIMIT within bounds", () => {
    const result = runGuard("SELECT * FROM users LIMIT 50", policy);
    expect(result.limitApplied).toBe(50);
  });

  test("caps SELECT with a large LIMIT", () => {
    const result = runGuard("SELECT * FROM users LIMIT 50000", policy);
    expect(result.limitApplied).toBe(10000);
  });

  test("allows unqualified tables", () => {
    expect(runGuard("SELECT * FROM users", policy).ok).toBe(true);
  });

  test("allows qualified tables inside the allow-list", () => {
    expect(runGuard("SELECT * FROM crm.users", policy).ok).toBe(true);
  });

  test("rejects qualified tables outside the allow-list", () => {
    expect(() => runGuard("SELECT * FROM mysql.user", policy)).toThrow(GuardRejectError);
  });

  test("allows EXPLAIN", () => {
    expect(runGuard("EXPLAIN SELECT * FROM users", policy).ok).toBe(true);
  });

  test("allows SHOW TABLES", () => {
    expect(runGuard("SHOW TABLES", policy).ok).toBe(true);
  });

  test("allows SHOW DATABASES", () => {
    expect(runGuard("SHOW DATABASES", policy).ok).toBe(true);
  });

  test("allows DESCRIBE", () => {
    expect(runGuard("DESCRIBE users", policy).ok).toBe(true);
  });

  test.each([
    "INSERT INTO users VALUES (1)",
    "UPDATE users SET name = 'test'",
    "DELETE FROM users WHERE id = 1",
    "CREATE TABLE test (id INT)",
    "DROP TABLE test",
    "GRANT ALL ON db.* TO user",
    "SET GLOBAL max_connections = 100",
    "USE other_db",
    "BEGIN",
    "COMMIT",
    "ROLLBACK",
  ])("rejects %s", (sql) => {
    expect(() => runGuard(sql, policy)).toThrow(GuardRejectError);
  });

  test("rejects SELECT FOR UPDATE", () => {
    expect(() => runGuard("SELECT * FROM users FOR UPDATE", policy)).toThrow(
      GuardRejectError
    );
  });

  test("rejects SELECT INTO OUTFILE", () => {
    expect(() =>
      runGuard('SELECT * FROM users INTO OUTFILE "/tmp/data.csv"', policy)
    ).toThrow(GuardRejectError);
  });

  test("rejects SELECT INTO OUTFILE with a comment-split clause", () => {
    expect(() =>
      runGuard("SELECT * FROM users INTO/**/OUTFILE '/tmp/data.csv'", policy)
    ).toThrow(GuardRejectError);
  });

  test("rejects LOCK IN SHARE MODE with a comment-split clause", () => {
    expect(() =>
      runGuard("SELECT * FROM users LOCK/**/IN/**/SHARE/**/MODE", policy)
    ).toThrow(GuardRejectError);
  });

  test("rejects SLEEP inside a subquery", () => {
    expect(() =>
      runGuard("SELECT * FROM users WHERE id IN (SELECT id FROM t WHERE SLEEP(0))", policy)
    ).toThrow(GuardRejectError);
  });

  test("rejects GET_LOCK", () => {
    expect(() => runGuard("SELECT GET_LOCK('x', 10)", policy)).toThrow(GuardRejectError);
  });

  test("rejects MASTER_POS_WAIT", () => {
    expect(() => runGuard("SELECT MASTER_POS_WAIT('bin.1', 4)", policy)).toThrow(
      GuardRejectError
    );
  });

  test("rejects a statement hidden inside a MySQL version comment", () => {
    expect(() => runGuard("/*!50000 UPDATE users SET x=1 */", policy)).toThrow(
      GuardRejectError
    );
  });

  test.each([
    "SELECT 1 /*!50000 ,SLEEP(5) */ FROM t LIMIT 1",
    "SELECT * FROM t LIMIT 5 /*!50000 FOR UPDATE */",
    "SELECT * FROM t LIMIT 5 /*!00000 INTO OUTFILE '/tmp/x' */",
    "SELECT 1 FROM t /*!50000 UNION SELECT user FROM mysql.user */ LIMIT 1",
  ])("rejects executable comments embedded in a SELECT: %s", (sql) => {
    expect(() => runGuard(sql, policy)).toThrow(/executable comments/i);
  });

  test("rejects EXPLAIN ANALYZE (would execute the query)", () => {
    expect(() => runGuard("EXPLAIN ANALYZE SELECT SLEEP(5)", policy)).toThrow(
      GuardRejectError
    );
  });

  test("rejects multiple statements", () => {
    expect(() => runGuard("SELECT 1; DROP TABLE users", policy)).toThrow(GuardRejectError);
  });

  test("rejects empty SQL", () => {
    expect(() => runGuard("", policy)).toThrow(GuardRejectError);
  });

  test("allows a column literally named sleep", () => {
    expect(runGuard("SELECT sleep FROM logs", policy).ok).toBe(true);
  });

  test("allows any database when the allow-list is *", () => {
    const wildcard: GuardPolicy = { ...policy, allowedDatabases: "*" };
    expect(runGuard("SELECT * FROM mysql.user", wildcard).ok).toBe(true);
  });
});
