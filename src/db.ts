export interface ColumnMeta {
  name: string;
  type: string;
}

export interface DbResult {
  rows: Record<string, unknown>[];
  columns: ColumnMeta[];
}

export interface QueryOptions {
  timeoutMs?: number;
}

export interface Db {
  query(sql: string, options?: QueryOptions): Promise<DbResult>;
  ping(timeoutMs?: number): Promise<void>;
  close(): Promise<void>;
}
