import mysql from "mysql2/promise";
import type { FieldPacket, Pool, PoolConnection } from "mysql2/promise";
import type { ColumnMeta, Db, DbResult, QueryOptions } from "../db";
import type { SslSettings } from "../config/config";
import { AcquireTimeoutError, QueryTimeoutError } from "../errors";

export interface MysqlConnectionOptions {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string | null;
  connectTimeoutMs: number;
  acquireTimeoutMs: number;
  poolSize: number;
  queueLimit: number;
  charset: string;
  ssl: SslSettings | null;
}

const TYPE_NAMES: Record<number, string> = {
  0: "DECIMAL",
  1: "TINYINT",
  2: "SMALLINT",
  3: "INT",
  4: "FLOAT",
  5: "DOUBLE",
  7: "TIMESTAMP",
  8: "BIGINT",
  9: "MEDIUMINT",
  10: "DATE",
  11: "TIME",
  12: "DATETIME",
  13: "YEAR",
  15: "VARCHAR",
  16: "BIT",
  245: "JSON",
  246: "DECIMAL",
  247: "ENUM",
  248: "SET",
  249: "TINYBLOB",
  250: "MEDIUMBLOB",
  251: "LONGBLOB",
  252: "BLOB",
  253: "VAR_STRING",
  254: "CHAR",
  255: "GEOMETRY",
};

export class MysqlDb implements Db {
  private readonly pool: Pool;
  private readonly acquireTimeoutMs: number;

  constructor(options: MysqlConnectionOptions) {
    this.acquireTimeoutMs = options.acquireTimeoutMs;
    this.pool = mysql.createPool({
      host: options.host,
      port: options.port,
      user: options.user,
      password: options.password,
      database: options.database ?? undefined,
      waitForConnections: true,
      connectionLimit: options.poolSize,
      queueLimit: options.queueLimit,
      multipleStatements: false,
      connectTimeout: options.connectTimeoutMs,
      charset: options.charset,
      ssl: options.ssl ?? undefined,
      // Preserve the server's DATE/DATETIME text. mysql2 otherwise turns it
      // into a JS Date using the client timezone, shifting values on output.
      dateStrings: true,
      supportBigNumbers: true,
      bigNumberStrings: true,
    });
  }

  async query(sql: string, options: QueryOptions = {}): Promise<DbResult> {
    const conn = await acquireConnection(this.pool, this.acquireTimeoutMs);
    let releaseConnection = true;

    try {
      const [rows, fields] = (await conn.query({
        sql,
        timeout: options.timeoutMs,
      })) as unknown as [unknown, FieldPacket[] | undefined];

      if (!Array.isArray(rows)) {
        throw new Error("Expected a row-returning statement, but MySQL returned a result header");
      }
      if (rows.length > 0 && Array.isArray(rows[0])) {
        throw new Error("Multiple result sets are not supported");
      }

      return {
        rows: rows as Record<string, unknown>[],
        columns: mapColumns(fields, rows as Record<string, unknown>[]),
      };
    } catch (err) {
      if (isTimeoutError(err)) {
        releaseConnection = false;
        conn.destroy();
        throw new QueryTimeoutError(sql);
      }
      throw err;
    } finally {
      if (releaseConnection) conn.release();
    }
  }

  async ping(timeoutMs = 5000): Promise<void> {
    const conn = await acquireConnection(this.pool, this.acquireTimeoutMs);
    try {
      await conn.ping();
    } finally {
      conn.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

export function createDb(options: MysqlConnectionOptions): Db {
  return new MysqlDb(options);
}

function acquireConnection(pool: Pool, timeoutMs: number): Promise<PoolConnection> {
  let timer: NodeJS.Timeout | undefined;

  return new Promise<PoolConnection>((resolve, reject) => {
    timer = setTimeout(() => {
      reject(new AcquireTimeoutError(timeoutMs));
    }, timeoutMs);

    pool.getConnection().then(
      (conn) => {
        if (timer) clearTimeout(timer);
        resolve(conn);
      },
      (err) => {
        if (timer) clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function mapColumns(
  fields: FieldPacket[] | undefined,
  rows: Record<string, unknown>[]
): ColumnMeta[] {
  if (fields && fields.length > 0) {
    return fields.map((field) => ({
      name: field.name,
      type: field.type === undefined ? "UNKNOWN" : TYPE_NAMES[field.type] ?? `TYPE_${field.type}`,
    }));
  }

  if (rows.length > 0) {
    return Object.keys(rows[0]).map((name) => ({ name, type: "UNKNOWN" }));
  }

  return [];
}

function isTimeoutError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: unknown }).code;
  return code === "ETIMEDOUT" || code === "PROTOCOL_SEQUENCE_TIMEOUT";
}
