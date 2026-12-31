import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { fakeColumn, fakeTable } from "../core/fakes/index.ts"
import type { Column } from "../core/index.ts"
import { cellChecks } from "../engines/postgresql/data.ts"
import { findUnevenRow, matchHeader } from "./import-check.ts"

const { relation } = fakeTable({
  oid: 20_000,
  name: "orders",
  columns: [
    fakeColumn("id", "bigint", { identity: "by-default" }),
    fakeColumn("customer_id", "bigint"),
    fakeColumn("status", "order_status", { defaultValue: "'pending'::order_status" }),
    fakeColumn("Total", "numeric(10,2)"),
    fakeColumn("with_tax", "numeric", { generated: true }),
    fakeColumn("note", "text", { nullable: true }),
    fakeColumn("NOTE", "text", { nullable: true }),
  ],
  rows: [],
})

describe("matchHeader", () => {
  test("finds the columns by name, in the order of the file", () => {
    const { matched, unknown, computed, missing } = matchHeader(
      ["note", "customer_id", " TOTAL "],
      relation,
    )
    assert.deepEqual(
      matched.map(({ position, column }) => [position, column.name]),
      [
        [0, "note"],
        [1, "customer_id"],
        [2, "Total"],
      ],
    )
    assert.deepEqual([unknown, computed, missing], [[], [], []])
  })

  test("lists what is not in the table, what the server computes and what is needed", () => {
    const { matched, unknown, computed, missing } = matchHeader(
      ["id", "colour", null, "with_tax", "Note"],
      relation,
    )
    assert.deepEqual(
      matched.map(({ column }) => column.name),
      ["id"],
    )
    // `Note` could be `note` or `NOTE`.
    assert.deepEqual(unknown, ["colour", "column 3, unnamed", "Note"])
    assert.deepEqual(computed, ["with_tax"])
    assert.deepEqual(missing, ["customer_id", "Total"])
  })

  test("refuses a column given twice, and a file without any column of the table", () => {
    assert.throws(() => matchHeader(["total", "id", "Total"], relation), {
      name: "RefusedError",
      message: /has the column Total twice/,
    })
    assert.throws(() => matchHeader(["1", "2", "with_tax"], relation), {
      name: "RefusedError",
      message: /^No column of the file can be written to orders\. Its first line must have/,
    })
  })
})

test("findUnevenRow finds the first row that is not as long as the header", () => {
  const header = ["a", "b"]
  assert.equal(findUnevenRow(header, [["1", null], ["2"], ["3", "4", "5"]]), 1)
  assert.equal(findUnevenRow(header, [["1", null]]), -1)
})

describe("cellChecks", () => {
  function check(typeName: string, typeOid: number, value: string | null, nullable = false) {
    const column: Column = {
      number: 1,
      name: "a",
      typeOid,
      typeName,
      nullable,
      defaultValue: null,
      identity: null,
      generated: false,
    }
    const enums = [{ oid: 16_400, schema: "public", name: "status", labels: ["new", "paid"] }]
    const [first] = cellChecks([column], [], enums)
    assert.ok(first !== undefined)
    return first(value)
  }

  test("accepts a value of the type, written in any way the type has", () => {
    assert.equal(check("bigint", 20, " 0042 "), null)
    assert.equal(check("boolean", 16, "yes"), null)
    assert.equal(check("text", 25, ""), null)
    assert.equal(check("status", 16_400, "paid"), null)
    // The server decides for a type nobody described.
    assert.equal(check("geometry", 99_999, "?"), null)
  })

  test("says what is wrong with the others", () => {
    assert.match(check("bigint", 20, "abc") ?? "", /^"abc" is not a valid bigint\./)
    assert.match(check("status", 16_400, "lost") ?? "", /Choose one of: new, paid\.$/)
  })

  test("accepts NULL only where the column does", () => {
    assert.equal(check("bigint", 20, null, true), null)
    assert.match(check("bigint", 20, null) ?? "", /^It is empty, which means NULL/)
  })

  test("counts characters, without the spaces the server cuts", () => {
    const three = "It has 4 characters, and character(3) takes 3 at most."
    assert.equal(check("character(3)", 1042, "EURO"), three)
    assert.equal(check("character(3)", 1042, "EUR  "), null)
    assert.equal(check("character varying(2)", 1043, "👍👍"), null)
    assert.notEqual(check("character varying(2)", 1043, "abc"), null)
    assert.equal(check("character varying", 1043, "a".repeat(1000)), null)
  })

  test("compares numbers with the precision once they are rounded", () => {
    const accepts = (value: string, typeName = "numeric(4,2)") =>
      check(typeName, 1700, value) === null
    assert.ok(accepts("99.99"))
    assert.ok(accepts("-0099.994"))
    assert.ok(accepts("NaN"))
    assert.ok(!accepts("99.995"))
    assert.ok(!accepts("-100"))
    assert.ok(accepts("0.994", "numeric(2,2)"))
    assert.ok(!accepts("0.995", "numeric(2,2)"))
    assert.ok(accepts("99.4", "numeric(2,0)"))
    assert.ok(!accepts("99.5", "numeric(2,0)"))
    assert.ok(accepts("123456", "numeric"))
  })
})
