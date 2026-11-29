import type { ColumnMeta, Db, DbResult, QueryOptions } from "../../src/db";

export class FakeDb implements Db {
  readonly queries: string[] = [];

  constructor(
    private readonly handler: (sql: string, options?: QueryOptions) => DbResult | Promise<DbResult>
  ) {}

  async query(sql: string, options?: QueryOptions): Promise<DbResult> {
    this.queries.push(sql);
    return this.handler(sql, options);
  }

  async ping(): Promise<void> {}

  async close(): Promise<void> {}
}

export function result(
  rows: Record<string, unknown>[],
  columns: ColumnMeta[] = []
): DbResult {
  return { rows, columns };
}
