import type { StatementType } from "./parser";

const ALLOWED_STATEMENTS: readonly StatementType[] = ["SELECT", "EXPLAIN", "SHOW", "DESCRIBE"];

export function isAllowedType(type: StatementType): boolean {
  return ALLOWED_STATEMENTS.includes(type);
}
