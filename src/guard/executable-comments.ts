import { GuardRejectError } from "../errors";

// MySQL/MariaDB execute the contents of /*!...*/ and /*M!...*/ comments.
// The SQL parser treats them as ordinary comments, so any AST-only check can
// be bypassed. Reject them textually, including when they appear inside a
// string literal: distinguishing the two reliably depends on sql_mode
// (NO_BACKSLASH_ESCAPES), and a false positive here is safer than a bypass.
const EXECUTABLE_COMMENT = /\/\*(?:!|M!)/i;

export function assertNoExecutableComments(sql: string): void {
  if (!EXECUTABLE_COMMENT.test(sql)) return;
  throw new GuardRejectError(
    "REJECTED",
    "MySQL/MariaDB executable comments (/*!...*/ or /*M!...*/) are not allowed",
    sql
  );
}
