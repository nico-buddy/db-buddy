import { resolveFormat, type SuccessEnvelope } from "../../src/output/envelope";
import { renderSuccess } from "../../src/output/format";

function envelope(overrides: Partial<SuccessEnvelope> = {}): SuccessEnvelope {
  return {
    ok: true,
    command: "query",
    profile: "dev",
    database: "crm",
    columns: [{ name: "id", type: "INT" }],
    rows: [{ id: 1 }],
    rowCount: 1,
    durationMs: 5,
    ...overrides,
  };
}

describe("resolveFormat", () => {
  test("uses table for a TTY", () => {
    expect(resolveFormat("auto", true)).toBe("table");
  });

  test("uses json for a pipe", () => {
    expect(resolveFormat("auto", false)).toBe("json");
  });

  test("honors an explicit format", () => {
    expect(resolveFormat("csv", true)).toBe("csv");
  });
});

describe("renderSuccess", () => {
  test("renders JSON", () => {
    const parsed = JSON.parse(renderSuccess(envelope(), "json", { maxColWidth: 60 }));
    expect(parsed.ok).toBe(true);
    expect(parsed.rows[0].id).toBe(1);
  });

  test("renders a table with headers and rows", () => {
    const text = renderSuccess(
      envelope({
        columns: [
          { name: "id", type: "INT" },
          { name: "name", type: "VARCHAR" },
        ],
        rows: [{ id: 1, name: "张三" }],
      }),
      "table",
      { maxColWidth: 60 }
    );

    expect(text).toContain("id");
    expect(text).toContain("name");
    expect(text).toContain("张三");
  });

  test("shows NULL and (no rows)", () => {
    const text = renderSuccess(
      envelope({ rows: [{ id: null }], rowCount: 1 }),
      "table",
      { maxColWidth: 60 }
    );
    expect(text).toContain("NULL");

    const empty = renderSuccess(envelope({ rows: [], rowCount: 0 }), "table", {
      maxColWidth: 60,
    });
    expect(empty).toContain("(no rows)");
  });

  test("truncates table cells to maxColWidth", () => {
    const text = renderSuccess(
      envelope({
        columns: [{ name: "payload", type: "VARCHAR" }],
        rows: [{ payload: "abcdefghij" }],
      }),
      "table",
      { maxColWidth: 5 }
    );
    expect(text).toContain("…");
  });

  test("renders CSV with escaping and empty NULLs", () => {
    const text = renderSuccess(
      envelope({
        columns: [
          { name: "id", type: "INT" },
          { name: "note", type: "VARCHAR" },
        ],
        rows: [{ id: 1, note: 'a,"b"\nc' }, { id: 2, note: null }],
        rowCount: 2,
      }),
      "csv",
      { maxColWidth: 60 }
    );

    expect(text.split("\n")[0]).toBe("id,note");
    expect(text).toContain('"a,""b""');
    expect(text).toContain("2,");
  });

  test("renders TSV with escaped control characters", () => {
    const text = renderSuccess(
      envelope({
        columns: [{ name: "note", type: "VARCHAR" }],
        rows: [{ note: "a\tb\nc" }],
      }),
      "tsv",
      { maxColWidth: 60 }
    );

    expect(text).toContain("a\\tb\\nc");
  });
});
