import { parseSQL } from "../../src/guard/parser";
import { checkDatabaseAccess } from "../../src/guard/database-access";
import { GuardRejectError } from "../../src/errors";

function check(sql: string, allowed: "*" | string[]): void {
  const { ast } = parseSQL(sql);
  checkDatabaseAccess(sql, ast, allowed);
}

describe("checkDatabaseAccess", () => {
  test("allows unqualified tables", () => {
    expect(() => check("SELECT * FROM users", ["crm"])).not.toThrow();
  });

  test("allows a qualified table inside the allow-list", () => {
    expect(() => check("SELECT * FROM crm.users", ["crm", "oa"])).not.toThrow();
  });

  test("rejects a qualified table outside the allow-list", () => {
    expect(() => check("SELECT * FROM oa.users", ["crm"])).toThrow(GuardRejectError);
  });

  test("rejects a disallowed database in a JOIN", () => {
    expect(() =>
      check("SELECT * FROM crm.users u JOIN oa.dept d ON u.dept_id = d.id", ["crm"])
    ).toThrow(GuardRejectError);
  });

  test("rejects a disallowed database in a subquery", () => {
    expect(() =>
      check("SELECT * FROM crm.users WHERE id IN (SELECT id FROM mysql.user)", ["crm"])
    ).toThrow(GuardRejectError);
  });

  test("allows everything when the allow-list is *", () => {
    expect(() => check("SELECT * FROM mysql.user", "*")).not.toThrow();
  });

  test("rejects all qualified tables when the allow-list is empty", () => {
    expect(() => check("SELECT * FROM crm.users", [])).toThrow(GuardRejectError);
  });
});
