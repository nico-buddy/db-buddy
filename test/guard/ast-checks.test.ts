import { checkAst } from "../../src/guard/ast-checks";
import { parseSQL } from "../../src/guard/parser";
import { GuardRejectError } from "../../src/errors";

function expectRejected(sql: string): void {
  const { ast } = parseSQL(sql);
  expect(() => checkAst(sql, ast)).toThrow(GuardRejectError);
}

function expectAllowed(sql: string): void {
  const { ast } = parseSQL(sql);
  expect(() => checkAst(sql, ast)).not.toThrow();
}

describe("checkAst", () => {
  test("allows a plain SELECT", () => {
    expectAllowed("SELECT * FROM users");
  });

  test("allows SELECT with common functions", () => {
    expectAllowed("SELECT COUNT(*), DATE_FORMAT(created_at, '%Y') FROM users GROUP BY 1");
  });

  test("allows SELECT INTO user variables", () => {
    expectAllowed("SELECT COUNT(*) INTO @cnt FROM users");
  });

  test("allows EXPLAIN SELECT", () => {
    expectAllowed("EXPLAIN SELECT 1");
  });

  test("allows subqueries without forbidden functions", () => {
    expectAllowed("SELECT * FROM users WHERE id IN (SELECT id FROM orders WHERE total > 100)");
  });

  test("rejects SELECT INTO OUTFILE", () => {
    expectRejected("SELECT * FROM users INTO OUTFILE '/tmp/x.csv'");
  });

  test("rejects SELECT INTO OUTFILE with comment-split clause", () => {
    expectRejected("SELECT * FROM users INTO/**/OUTFILE '/tmp/x.csv'");
  });

  test("rejects SELECT INTO DUMPFILE", () => {
    expectRejected("SELECT * FROM users INTO DUMPFILE '/tmp/x.bin'");
  });

  test("rejects SELECT FOR UPDATE", () => {
    expectRejected("SELECT * FROM users FOR UPDATE");
  });

  test("rejects SELECT FOR UPDATE NOWAIT", () => {
    expectRejected("SELECT * FROM users FOR UPDATE NOWAIT");
  });

  test("rejects SELECT FOR UPDATE SKIP LOCKED", () => {
    expectRejected("SELECT * FROM users FOR UPDATE SKIP LOCKED");
  });

  test("rejects SELECT LOCK IN SHARE MODE", () => {
    expectRejected("SELECT * FROM users LOCK IN SHARE MODE");
  });

  test("rejects SELECT LOCK IN SHARE MODE with comment-split clause", () => {
    expectRejected("SELECT * FROM users LOCK/**/IN/**/SHARE/**/MODE");
  });

  test("rejects SLEEP()", () => {
    expectRejected("SELECT SLEEP(5)");
  });

  test("rejects BENCHMARK()", () => {
    expectRejected("SELECT BENCHMARK(1000000, SHA1('test'))");
  });

  test("rejects LOAD_FILE()", () => {
    expectRejected('SELECT LOAD_FILE("/etc/passwd")');
  });

  test("rejects forbidden function inside a subquery", () => {
    expectRejected("SELECT * FROM users WHERE id IN (SELECT id FROM t WHERE SLEEP(0))");
  });

  test("rejects GET_LOCK (named-lock DoS)", () => {
    expectRejected("SELECT GET_LOCK('x', 10)");
  });

  test("rejects RELEASE_LOCK", () => {
    expectRejected("SELECT RELEASE_LOCK('x')");
  });

  test("rejects RELEASE_ALL_LOCKS", () => {
    expectRejected("SELECT RELEASE_ALL_LOCKS()");
  });

  test("rejects IS_FREE_LOCK / IS_USED_LOCK", () => {
    expectRejected("SELECT IS_FREE_LOCK('x'), IS_USED_LOCK('x')");
  });

  test("rejects MASTER_POS_WAIT (replication-position block)", () => {
    expectRejected("SELECT MASTER_POS_WAIT('bin.1', 4)");
  });

  test("rejects SOURCE_POS_WAIT (MySQL 8 renamed)", () => {
    expectRejected("SELECT SOURCE_POS_WAIT('bin.1', 4)");
  });

  test("rejects WAIT_FOR_EXECUTED_GTID_SET (GTID block)", () => {
    expectRejected("SELECT WAIT_FOR_EXECUTED_GTID_SET('x', 10)");
  });

  test("rejects forbidden function regardless of case", () => {
    expectRejected("SELECT Sys_Exec('x')");
  });

  test("rejects sys_eval (lib_mysqludf_sys)", () => {
    expectRejected("SELECT sys_eval('id')");
  });

  test("allows SELECT of a column literally named 'sleep'", () => {
    expectAllowed("SELECT sleep FROM logs");
  });

  test("allows SELECT of a column literally named 'benchmark'", () => {
    expectAllowed("SELECT benchmark FROM t");
  });
});
