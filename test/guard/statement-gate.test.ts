import { isAllowedType } from "../../src/guard/statement-gate";

describe("isAllowedType", () => {
  test.each(["SELECT", "EXPLAIN", "SHOW", "DESCRIBE"] as const)("allows %s", (type) => {
    expect(isAllowedType(type)).toBe(true);
  });

  test.each([
    "INSERT",
    "UPDATE",
    "DELETE",
    "CREATE",
    "ALTER",
    "DROP",
    "TRUNCATE",
    "SET",
    "USE",
    "GRANT",
    "REVOKE",
    "UNKNOWN",
  ] as const)("rejects %s", (type) => {
    expect(isAllowedType(type)).toBe(false);
  });
});
