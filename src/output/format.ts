import stringWidth from "string-width";
import type { ColumnMeta } from "../db";
import type { ResolvedFormat, SuccessEnvelope } from "./envelope";

export interface RenderOptions {
  maxColWidth: number;
}

export function renderSuccess(envelope: SuccessEnvelope, format: ResolvedFormat, options: RenderOptions): string {
  switch (format) {
    case "json":
      return JSON.stringify(envelope, null, 2);
    case "csv":
      return renderDelimited(envelope, ",");
    case "tsv":
      return renderDelimited(envelope, "\t");
    case "table":
      return renderTable(envelope, options);
  }
}

function renderTable(envelope: SuccessEnvelope, options: RenderOptions): string {
  const columns = columnsOf(envelope);
  if (columns.length === 0) {
    return envelope.rows.length === 0 ? "(no columns)" : renderRowsWithoutColumns(envelope);
  }

  const headers = columns.map((column) => column.name);
  const body = envelope.rows.map((row) =>
    columns.map((column) => tableCell(row[column.name]))
  );

  const widths = columns.map((column, index) => {
    const contentWidth = Math.max(
      displayWidth(headers[index]),
      ...body.map((row) => displayWidth(row[index]))
    );
    return Math.max(1, Math.min(contentWidth, options.maxColWidth));
  });

  const numeric = columns.map((column) => isNumericType(column.type));

  const lines: string[] = [];
  lines.push(formatRow(headers, widths, numeric.map(() => false)));
  lines.push(widths.map((width) => "-".repeat(width)).join("  "));

  if (body.length === 0) {
    lines.push("(no rows)");
    return lines.join("\n");
  }

  for (const row of body) {
    lines.push(formatRow(row, widths, numeric));
  }

  return lines.join("\n");
}

function renderRowsWithoutColumns(envelope: SuccessEnvelope): string {
  return envelope.rows.map((row) => JSON.stringify(row)).join("\n");
}

function formatRow(cells: string[], widths: number[], numeric: boolean[]): string {
  return cells
    .map((cell, index) => {
      const fitted = fit(cell, widths[index], numeric[index]);
      return pad(fitted, widths[index], numeric[index]);
    })
    .join("  ")
    .replace(/\s+$/, "");
}

function renderDelimited(
  envelope: SuccessEnvelope,
  delimiter: "," | "\t"
): string {
  const columns = columnsOf(envelope);
  const escape = delimiter === "," ? csvCell : tsvCell;
  const lines: string[] = [];

  if (columns.length > 0) {
    lines.push(columns.map((column) => escape(column.name)).join(delimiter));
  }

  for (const row of envelope.rows) {
    if (columns.length === 0) {
      lines.push(JSON.stringify(row));
      continue;
    }
    lines.push(columns.map((column) => escape(machineCell(row[column.name]))).join(delimiter));
  }

  return lines.join("\n");
}

function columnsOf(envelope: SuccessEnvelope): ColumnMeta[] {
  if (envelope.columns.length > 0) return envelope.columns;
  if (envelope.rows.length > 0) {
    return Object.keys(envelope.rows[0]).map((name) => ({ name, type: "UNKNOWN" }));
  }
  return [];
}

function tableCell(value: unknown): string {
  const text = plainCell(value);
  return text
    .replace(/\r\n/g, "\\n")
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t");
}

function plainCell(value: unknown): string {
  if (value === null) return "NULL";
  if (value === undefined) return "";
  return machineCell(value);
}

function machineCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return value.toString("base64");
  if (typeof value === "object") return JSON.stringify(value) ?? "";
  return String(value);
}

function csvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function tsvCell(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\t/g, "\\t")
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n");
}

function isNumericType(type: string): boolean {
  return [
    "TINYINT",
    "SMALLINT",
    "MEDIUMINT",
    "INT",
    "BIGINT",
    "DECIMAL",
    "FLOAT",
    "DOUBLE",
    "YEAR",
    "BIT",
  ].includes(type);
}

function displayWidth(text: string): number {
  return stringWidth(text);
}

function fit(text: string, width: number, rightAlign: boolean): string {
  if (displayWidth(text) <= width) return text;

  const target = Math.max(0, width - 1);
  const chars = Array.from(text);

  if (rightAlign) {
    let result = "";
    let used = 0;
    for (let index = chars.length - 1; index >= 0; index--) {
      const charWidth = displayWidth(chars[index]);
      if (used + charWidth > target) break;
      result = chars[index] + result;
      used += charWidth;
    }
    return `…${result}`;
  }

  let result = "";
  let used = 0;
  for (const char of chars) {
    const charWidth = displayWidth(char);
    if (used + charWidth > target) break;
    result += char;
    used += charWidth;
  }
  return `${result}…`;
}

function pad(text: string, width: number, rightAlign: boolean): string {
  const padding = Math.max(0, width - displayWidth(text));
  return rightAlign ? " ".repeat(padding) + text : text + " ".repeat(padding);
}
