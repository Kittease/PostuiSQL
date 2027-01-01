import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { widthOf } from "tui"
import type { ChartSpec, Row } from "../../core/index.ts"
import { themes } from "../theme.ts"
import type { ChartData } from "./data.ts"
import { chartData, fieldsOf, openChart, orderFields, orderRows } from "./testing.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/charts/table.test.ts
const asText = { serializers: [(value: string) => value] }

function tableOf(rows: readonly Row[], options: Partial<ChartSpec> = {}): ChartData {
  const { x = null, y = [], series = null, decimals = null } = options
  return chartData(orderFields, rows, { type: "table", x, y, series, decimals })
}

function linesOf(data: ChartData, columns: number, rows: number): string[] {
  return openChart("table", data, columns, rows).screen.trimEnd().split("\n")
}

describe("snapshots", () => {
  for (const [columns, rows] of [
    [20, 5],
    [54, 14],
    [120, 30],
  ] as const) {
    test(`a table at ${columns}x${rows}`, (t) => {
      const data = tableOf(orderRows, { decimals: 2 })
      t.assert.snapshot(openChart("table", data, columns, rows).screen, asText)
    })
  }
})

describe("numbers", () => {
  const row = (id: string, total: string | null): Row => [id, "Ada", "01000", total, "t", "x"]

  test("have separators and the decimals of the mapping, and end in the same column", () => {
    const data = tableOf([row("7", "-1234.5"), row("12345", "0.126"), row("8", null)], {
      decimals: 2,
    })
    assert.deepEqual(linesOf(data, 60, 5), [
      "    id  customer  postcode      total  paid  note",
      "     7  Ada       01000     -1,234.50  true  x",
      "12,345  Ada       01000          0.13  true  x",
      "     8  Ada       01000          NULL  true  x",
    ])
  })

  test("share the decimals of the server without a mapping, two at most", () => {
    const totals = (...given: readonly string[]) =>
      linesOf(
        tableOf(
          given.map((total) => row("1", total)),
          { y: ["total"] },
        ),
        20,
        5,
      ).slice(1)
    assert.deepEqual(totals("1", "2.5"), ["  1.0", "  2.5"])
    assert.deepEqual(totals("1.3333333", "20"), [" 1.33", "20.00"])
  })

  test("keep every digit", () => {
    const data = tableOf([row("1", "9007199254740993.1")], { y: ["total"], decimals: 1 })
    assert.equal(linesOf(data, 40, 3)[1], "9,007,199,254,740,993.1")
  })

  test("are recognised in a y column whatever its type", () => {
    const fields = fieldsOf("price", "code")
    const spec = { type: "table", x: "code", y: ["price"], series: null, decimals: 1 } as const
    const data = chartData(fields, [["1200", "0042"]], spec)
    assert.deepEqual(linesOf(data, 30, 3), ["code    price", "0042  1,200.0"])
  })
})

test("booleans are words, and a small number that a server has in one stays", () => {
  const rows = ["t", "f", "5"].map((paid): Row => ["1", "Ada", "01000", "1", paid, "x"])
  const lines = linesOf(tableOf(rows, { y: ["paid"] }), 20, 5)
  assert.deepEqual(
    lines.map((line) => line.trim()),
    ["paid", "true", "false", "5"],
  )
})

describe("the rows", () => {
  test("that do not fit are counted", () => {
    for (let rows = 3; rows <= 40; rows++) {
      const lines = linesOf(tableOf(orderRows, { x: "id" }), 30, rows)
      assert.equal(lines.length, rows)
      assert.equal(lines.at(-1), `+${(1500 - (rows - 2)).toLocaleString("en-US")} more`)
    }
  })

  test("have no such line when they all fit", () => {
    const data = tableOf(orderRows.slice(0, 5), { x: "id" })
    assert.equal(linesOf(data, 30, 6).length, 6)
    assert.doesNotMatch(linesOf(data, 30, 6).join("\n"), /more/)
    assert.equal(linesOf(data, 30, 5).at(-1), "+2 more")
  })

  test("are counted beyond those that are prepared", () => {
    const lines = linesOf(tableOf(orderRows, { x: "id" }), 30, 400)
    assert.equal(lines.at(-1), "+1,200 more")
    assert.equal(lines.length, 302)
  })

  test("are on one line each", () => {
    const [, first] = linesOf(tableOf([["1", "a\n\tb\u001b[0m", null, null, null, null]]), 80, 4)
    assert.match(first ?? "", /a b \[0m/)
  })
})

describe("the columns", () => {
  test("are those of the mapping when it names some", () => {
    const [heading] = linesOf(tableOf(orderRows, { x: "customer", y: ["total", "id"] }), 60, 5)
    assert.match(heading ?? "", /^customer +total +id$/)
  })

  test("that do not fit are counted", () => {
    assert.match(
      linesOf(tableOf(orderRows), 40, 5).at(-1) ?? "",
      /^\+1,497 more · \d columns? hidden$/,
    )
    assert.match(linesOf(tableOf(orderRows), 24, 5).at(-1) ?? "", /^\+1,497 more · \+\d cols$/)
    assert.match(linesOf(tableOf(orderRows.slice(0, 1)), 25, 5).at(-1) ?? "", /^\d columns hidden$/)
  })

  test("cut text before numbers", () => {
    const wide = "a long name that takes the whole width"
    const data = tableOf([["1", wide, null, "1234567.5", null, null]], {
      x: "customer",
      y: ["total"],
    })
    assert.deepEqual(linesOf(data, 24, 3), ["customer           total", "a long nam…  1,234,567.5"])
  })
})

test("NULL is muted, and the names of the columns are bold", () => {
  const { terminal } = openChart("table", tableOf([["1", null, "x", null, null, null]]), 80, 4)
  const at = terminal.find("NULL")
  assert.equal(terminal.cell(at?.x ?? 0, at?.y ?? 0).fg, themes.dark.muted)
  assert.equal(terminal.cell(4, 0).bold, true)
  assert.equal(terminal.cell(1, 1).fg, themes.dark.text)
})

test("a table without rows or with an unknown column says so", () => {
  assert.match(tableOf([]).problem ?? "", /returned no rows/)
  assert.match(tableOf(orderRows, { x: "shop" }).problem ?? "", /no column named shop/)
})

test("a table is drawn in any area with room for one row", () => {
  const data = tableOf(orderRows, { decimals: 2 })
  for (let columns = 1; columns <= 60; columns++) {
    for (let rows = 1; rows <= 8; rows++) {
      const { screen } = openChart("table", data, columns, rows)
      const fits = columns >= widthOf("+1,499 more") && rows >= 3
      assert.match(screen, fits ? /^\s*id[\s\S]*\+1,49\d more/ : /^[t…]/, `${columns}x${rows}`)
    }
  }
})
