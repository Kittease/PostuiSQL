// The line that tells the filters and the sort of the rows.

import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createTestApp } from "tui"
import { readFilters } from "../../engines/postgresql/sql.ts"
import { darkTheme } from "../theme.ts"
import { drawChips } from "./chips.ts"
import { chipsOf } from "./testing.ts"

const chips = (sql: string) => chipsOf(sql, readFilters(sql)?.sorts ?? [])

function draw(columns: number, texts: readonly string[]) {
  const app = createTestApp({
    columns,
    rows: 2,
    view: (frame) => drawChips({ frame, theme: darkTheme, rect: frame.rect }, texts),
  })
  return { line: app.screen().at(0)?.trimEnd(), cell: (x: number) => app.cell(x, 0) }
}

describe("the chips of a statement", () => {
  test("are its conditions, then its sorts, whoever wrote them", () => {
    const sql =
      "SELECT * FROM t WHERE a = 1 AND (b > 2 OR c) ORDER BY a DESC, b, lower(c), d NULLS FIRST"
    assert.deepEqual(chips(sql), [
      "a = 1",
      "b > 2 OR c",
      "a ▼",
      "b ▲",
      "by lower(c)",
      "d ▲ nulls first",
    ])
  })

  test("are none without a clause that can be edited", () => {
    assert.deepEqual(chips("SELECT * FROM t"), [])
    assert.deepEqual(chips("SELECT a, count(*) FROM t WHERE b GROUP BY a ORDER BY a"), [])
    assert.deepEqual(chips("INSERT INTO t DEFAULT VALUES"), [])
  })

  test("are on one short line, without control characters", () => {
    const [chip = ""] = chips(`SELECT * FROM t WHERE a = 'x\u001b[31m'\n  OR b = 2`)
    assert.ok(
      [...chip].every((character) => character >= " "),
      JSON.stringify(chip),
    )
    assert.match(chip, /OR b = 2$/)
    assert.equal(chips(`SELECT * FROM t WHERE a = '${"漢".repeat(50)}'`)[0]?.length, 23)
  })
})

describe("drawing the chips", () => {
  test("writes them side by side, on a background of their own", () => {
    const { line, cell } = draw(40, ["a = 1", "b ▼"])
    assert.equal(line, " a = 1   b ▼")
    assert.equal(cell(0).bg, darkTheme.selection)
    assert.notEqual(cell(7).bg, darkTheme.selection)
    assert.equal(cell(8).bg, darkTheme.selection)
  })

  test("cuts the last one, then counts those without room", () => {
    const texts = ["status = 'paid'", "total > 1000", "total ▼"]
    assert.equal(draw(60, texts).line, " status = 'paid'   total > 1000   total ▼")
    assert.equal(draw(40, texts).line, " status = 'paid'   total > 1000  +1 more")
    assert.equal(draw(37, texts).line, " status = 'paid'   total > …  +1 more")
    assert.equal(draw(28, texts).line, " status = 'paid'  +2 more")
    assert.equal(draw(20, texts).line, " status = …  +2 more")
  })
})
