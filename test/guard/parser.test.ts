import { parseSQL } from "../../src/guard/parser";
import { GuardRejectError } from "../../src/errors";

describe("parseSQL", () => {
  test("parses a SELECT query", () => {
    const result = parseSQL("SELECT * FROM users WHERE id = 1");
    expect(result.type).toBe("SELECT");
    expect(result.ast).toBeDefined();
  });

  test("parses a trailing-semicolon SELECT as one statement", () => {
    const result = parseSQL("SELECT * FROM users;");
    expect(result.type).toBe("SELECT");
  });

  test("parses a UNION as SELECT", () => {
    const result = parseSQL("SELECT 1 UNION SELECT 2");
    expect(result.type).toBe("SELECT");
  });

  test("parses an EXPLAIN query", () => {
    expect(parseSQL("EXPLAIN SELECT * FROM users").type).toBe("EXPLAIN");
  });

  test("parses a SHOW query", () => {
    expect(parseSQL("SHOW TABLES").type).toBe("SHOW");
  });

  test("parses a DESCRIBE query", () => {
    expect(parseSQL("DESCRIBE users").type).toBe("DESCRIBE");
  });

  test("parses a SELECT with JOIN", () => {
    const result = parseSQL("SELECT u.name FROM users u JOIN posts p ON u.id = p.user_id");
    expect(result.type).toBe("SELECT");
  });

  test("throws on empty SQL", () => {
    expect(() => parseSQL("")).toThrow(GuardRejectError);
  });

  test("throws on whitespace-only SQL", () => {
    expect(() => parseSQL("   ")).toThrow(GuardRejectError);
  });

  test("throws on unparseable SQL", () => {
    expect(() => parseSQL("NOT A VALID QUERY AT ALL!!!")).toThrow(GuardRejectError);
  });

  test("throws on multi-statement SQL", () => {
    expect(() => parseSQL("SELECT 1; DROP TABLE users")).toThrow(GuardRejectError);
  });

  test.each([
    "SELECT 1 /*!50000 ,SLEEP(5) */ FROM t LIMIT 1",
    "SELECT * FROM t LIMIT 5 /*!50000 FOR UPDATE */",
    "SELECT * FROM t LIMIT 5 /*!00000 INTO OUTFILE '/tmp/x' */",
    "SELECT 1 FROM t /*!50000 UNION SELECT user FROM mysql.user */ LIMIT 1",
    "SELECT 1 /*M!50000 ,SLEEP(5) */ FROM t LIMIT 1",
  ])("rejects executable comments: %s", (sql) => {
    expect(() => parseSQL(sql)).toThrow(/executable comments/i);
  });

  test("rejects executable-comment text even inside a string literal", () => {
    expect(() => parseSQL("SELECT '/*!50000 SLEEP(5) */' AS s")).toThrow(
      /executable comments/i
    );
  });
});
