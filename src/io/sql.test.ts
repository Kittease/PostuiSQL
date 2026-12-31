import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { insertWriter, sqlLiteral } from "../engines/postgresql/exports.ts"
import { writeAll } from "./rows.ts"

const id = { name: "id", typeOid: 23 }
const note = { name: "note", typeOid: 25 }

describe("sqlLiteral", () => {
  const unknownOid = 99_999
  const cases: [type: string, typeOid: number, value: string | null, literal: string][] = [
    ["NULL", 25, null, "NULL"],
    ["boolean", 16, "t", "true"],
    ["boolean", 16, "f", "false"],
    ["smallint", 21, "-32768", "-32768"],
    ["integer", 23, "42", "42"],
    ["bigint", 20, "-9223372036854775808", "-9223372036854775808"],
    ["numeric", 1700, "12345678901234567890.1200", "12345678901234567890.1200"],
    ["numeric", 1700, "NaN", "'NaN'"],
    ["real", 700, "1.5e-07", "1.5e-07"],
    ["double precision", 701, "-0", "'-0'"],
    ["double precision", 701, "-0.5", "-0.5"],
    ["double precision", 701, "-Infinity", "'-Infinity'"],
    ["text", 25, "", "''"],
    ["text", 25, "NULL", "'NULL'"],
    ["text", 25, "42", "'42'"],
    ["text", 25, "it's\n日本語 🐘", "'it''s\n日本語 🐘'"],
    ["text", 25, "'); DROP TABLE orders; --", "'''); DROP TABLE orders; --'"],
    ["text", 25, "a\\b", "E'a\\\\b'"],
    ["jsonb", 3802, '{"sku": "it\'s"}', "'{\"sku\": \"it''s\"}'"],
    ["text[]", 1009, '{a,NULL,"b c"}', "'{a,NULL,\"b c\"}'"],
    ["integer[]", 1007, "{1,2}", "'{1,2}'"],
    ["bytea", 17, "\\x00ff", "E'\\\\x00ff'"],
    [
      "uuid",
      2950,
      "00000000-0000-0000-0000-000000000001",
      "'00000000-0000-0000-0000-000000000001'",
    ],
    ["date", 1082, "2026-12-30", "'2026-12-30'"],
    ["timestamptz", 1184, "2026-12-30 12:00:00.5+00", "'2026-12-30 12:00:00.5+00'"],
    ["interval", 1186, "1 mon -2 days 03:00:00", "'1 mon -2 days 03:00:00'"],
    ["enum", unknownOid, "shipped", "'shipped'"],
  ]
  for (const [type, typeOid, value, literal] of cases) {
    test(`${type}: ${JSON.stringify(value)}`, () => {
      assert.equal(sqlLiteral(value, typeOid), literal)
    })
  }
})

describe("insertWriter", () => {
  test("writes the rows as one statement with quoted names", () => {
    const columns = [id, { name: "Unit price", typeOid: 1700 }, { name: "order", typeOid: 25 }]
    const text = writeAll(insertWriter(columns, { schema: "public", table: "Order items" }), [
      ["1", "9.90", "a"],
      ["2", null, "b"],
    ])
    assert.equal(
      text,
      `INSERT INTO public."Order items" (id, "Unit price", "order") VALUES
  (1, 9.90, 'a'),
  (2, NULL, 'b');
`,
    )
  })

  test("starts a new statement when one is full", () => {
    const writer = insertWriter([id], { table: "t", rowsPerStatement: 2 })
    assert.equal(
      writeAll(writer, [["1"], ["2"], ["3"]]),
      "INSERT INTO t (id) VALUES\n  (1),\n  (2);\nINSERT INTO t (id) VALUES\n  (3);\n",
    )
  })

  test("writes nothing without rows", () => {
    assert.equal(writeAll(insertWriter([id, note], { table: "t" }), []), "")
  })

  test("leaves generated columns out and keeps the values of identity columns", () => {
    const columns = [
      { ...id, identityAlways: true },
      { name: "total", typeOid: 1700, generated: true },
      note,
    ]
    assert.equal(
      writeAll(insertWriter(columns, { table: "t" }), [["7", "10.00", "x"]]),
      "INSERT INTO t (id, note) OVERRIDING SYSTEM VALUE VALUES\n  (7, 'x');\n",
    )
  })

  test("inserts a row of defaults when every column is generated", () => {
    const writer = insertWriter([{ ...id, generated: true }], { table: "t" })
    assert.equal(writeAll(writer, [["1"]]), "INSERT INTO t DEFAULT VALUES;\n")
  })
})
