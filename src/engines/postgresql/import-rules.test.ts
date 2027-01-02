import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { PgError } from "../../core/index.ts"
import { type CopyPlace, copyPlaceOf, missingKeyOf } from "./import-rules.ts"

/** The place in the context of an error, for a COPY of 9 rows into `orders`. */
function placeIn(where: string, columns: readonly string[] = ["id", "status"]): CopyPlace | null {
  const error = new PgError({ severity: "ERROR", code: "22P02", message: "no", where })
  return copyPlaceOf(error, "orders", columns, 9)
}

describe("copyPlaceOf", () => {
  test("reads the row and the column in any language", () => {
    for (const where of [
      'COPY orders, line 7, column status: "lost"',
      "COPY orders, line 7, column status: null input",
      "COPY orders, ligne 7, colonne status : « lost »",
      "COPY orders, Zeile 7, Spalte status: »lost«",
      'COPY orders, 行 7, 列 status: "lost"',
    ]) {
      assert.deepEqual(placeIn(where), { row: 7, column: "status" }, where)
    }
    assert.deepEqual(placeIn("COPY orders, line 7"), { row: 7, column: null })
  })

  test("does not take the values of the row for a column", () => {
    const row = { row: 7, column: null }
    assert.deepEqual(placeIn('COPY orders, line 7: "1\\tstatus: x"'), row)
    assert.deepEqual(placeIn('COPY orders, line 7: ", a status: x"'), row)
  })

  test("takes the longest name that fits", () => {
    const names = ["size", "size: new", "new"]
    assert.deepEqual(placeIn('COPY orders, line 2, column size: new: "x"', names), {
      row: 2,
      column: "size: new",
    })
  })

  test("finds the line of the table below the functions of a trigger", () => {
    const where = `PL/pgSQL function check_order() line 3 at RAISE\nCOPY orders, line 4: "1\tx"`
    assert.deepEqual(placeIn(where), { row: 4, column: null })
  })

  test("is null without a line, for another table and for a row that was not sent", () => {
    for (const where of [
      "",
      "COPY orders",
      "COPY orders_2, line 3",
      "COPY other, line 3",
      "COPY orders, line 10",
      "COPY orders, line 0",
      'SQL statement "SELECT 1 FROM ONLY customers"',
    ]) {
      assert.equal(placeIn(where), null, where)
    }
  })
})

describe("missingKeyOf", () => {
  const keyIn = (code: string, detail: string) =>
    missingKeyOf(new PgError({ severity: "ERROR", code, message: "no", detail }))

  test("knows the values of the key", () => {
    const key = keyIn("23503", 'Key (a, b)=(1, x, (y)) is not present in table "c".')
    assert.deepEqual(key?.columns, ["a", "b"])
    assert.equal(key?.isOf("1, x, (y)"), true)
    assert.equal(key?.isOf("1, x"), false)
    assert.equal(key?.isOf("x, (y)"), false)
  })

  test("is null for another error, and when the server hides the key", () => {
    assert.equal(keyIn("23505", "Key (a)=(1) already exists."), null)
    assert.equal(keyIn("23503", 'Key is not present in table "c".'), null)
  })
})
