import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { columnField, computedField } from "../../core/fakes/database.ts"
import type { Field, Relation, Row, Value } from "../../core/index.ts"
import { CsvParser } from "../../io/csv.ts"
import { focusPanel } from "../actions.ts"
import { openSample } from "../demo.ts"
import { columnOf } from "../grid/columns.ts"
import { Grid } from "../grid/grid.ts"
import { SyntheticSource, valueAt } from "../grid/testing.ts"
import type { CopiedRows } from "./copy.state.ts"
import { pressTime } from "./copy.ts"

const sizes = [
  [80, 24],
  [160, 50],
] as const

interface CopyTest {
  readonly ui: UiTest
  readonly grid: Grid
  readonly source: SyntheticSource
  /** Presses the keys, written as for a binding, and waits for what they start. */
  readonly go: (keys: string) => Promise<void>
  /** Types a command after `:`, and waits for its end. */
  readonly run: (command: string) => Promise<void>
  /** What the clipboard holds. */
  readonly copied: () => string
}

interface Shown {
  readonly rowCount: number
  readonly fields: readonly Field[]
  readonly content?: (row: number, column: number) => Value
}

/** A source whose fields are chosen by the test. */
class NamedSource extends SyntheticSource {
  override readonly fields: readonly Field[]

  constructor(rowCount: number, fields: readonly Field[], content: Shown["content"]) {
    super(rowCount, fields.length, content)
    this.fields = fields
  }
}

/** The app with a grid in the Results tab, which has the focus. Its first rows are loaded. */
async function open(
  { rowCount, fields, content }: Shown,
  { columns, rows }: { columns?: number; rows?: number } = {},
): Promise<CopyTest> {
  const ui = openUiTest({ columns, rows })
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  const source = new NamedSource(rowCount, fields, content)
  const grid = new Grid({
    source,
    columns: fields.map(({ name }) => columnOf(name, "text", { primary: false, foreign: false })),
    windowSize: 200,
    run: ui.app.run,
  })
  ui.update((state) => {
    state.grid = grid
    focusPanel(state, "results")
  })
  await ui.settle()
  ui.services.clipboard.text = "before"
  const go = async (keys: string) => {
    ui.press(...keys.split(" "))
    await ui.settle()
  }
  const run = async (command: string) => {
    ui.press(":", ...[...command].map((char) => (char === " " ? "space" : char)), "enter")
    await ui.settle()
  }
  return { ui, grid, source, go, run, copied: () => ui.services.clipboard.text }
}

const plain = [computedField("c0"), computedField("c1"), computedField("c2")]

/** The rows kept to be pasted. */
function kept(ui: UiTest): CopiedRows | null {
  return ui.app.state.copy.rows
}

/** The rows with these numbers as they are copied by default. */
function tsv(...rows: readonly number[]): string {
  const lines = rows.map((row) => [0, 1, 2].map((column) => valueAt(row, column)).join("\t"))
  return ["c0\tc1\tc2", ...lines, ""].join("\n")
}

function relationOf(ui: UiTest, name: string): Relation {
  const found = ui.services.shop.find(name)
  assert.ok(found, name)
  return found.relation
}

for (const [columns, rows] of sizes) {
  describe(`at ${columns}x${rows}`, () => {
    for (const [keys, expected, message] of [
      ["y", valueAt(0, 0), "Copied the value."],
      ["j 2 l y", valueAt(1, 2), "Copied the value."],
      ["j y y", tsv(1), "Copied 1 row."],
      ["j 3 y y", tsv(1, 2, 3), "Copied 3 rows."],
      ["j 3 y", tsv(1, 2, 3), "Copied 3 rows."],
      ["j y 3 y", tsv(1, 2, 3), "Copied 3 rows."],
      ["space j space y", tsv(0, 2), "Copied 2 rows."],
      ["space j space y y", tsv(0, 2), "Copied 2 rows."],
      ["j V 2 j y", tsv(1, 2, 3), "Copied 3 rows."],
      ["j V 2 j y y", tsv(1, 2, 3), "Copied 3 rows."],
      ["4 space j V j y", tsv(0, 1, 2, 3, 5, 6), "Copied 6 rows."],
      ["y y j y y", tsv(1), "Copied 1 row."],
      ["y j y", valueAt(1, 0), "Copied the value."],
      ["y y y", valueAt(0, 0), "Copied the value."],
    ] as const) {
      test(`${keys} says ${message}`, async () => {
        const { ui, grid, go, copied } = await open(
          { rowCount: 500, fields: plain },
          { columns, rows },
        )
        await go(keys)
        assert.equal(copied(), expected)
        // Only the last copy is told, and nothing stays selected.
        assert.deepEqual(
          ui.app.state.notifications.map((one) => one.message),
          [message],
        )
        assert.ok(ui.screen().includes(message), ui.screen())
        assert.equal(grid.selectedCount, 0)
        assert.match(ui.screen(), / NORMAL /)
      })
    }

    for (const [format, expected, as] of [
      ["tsv", 'id\tnote\ttags\n1\t\t{a,b}\n2\t""\t\n3\t"say ""hi""\tnow"\t{}\n', ""],
      ["csv", 'id,note,tags\n1,,"{a,b}"\n2,"",\n3,"say ""hi""\tnow",{}\n', " as CSV"],
      [
        "json",
        '[{"id":1,"note":null,"tags":["a","b"]},\n{"id":2,"note":"","tags":null},\n{"id":3,"note":"say \\"hi\\"\\tnow","tags":[]}]\n',
        " as JSON",
      ],
    ] as const) {
      test(`:copy ${format} copies the selected rows, NULL and quotes included`, async () => {
        const values: readonly Row[] = [
          ["1", null, "{a,b}"],
          ["2", "", null],
          ["3", 'say "hi"\tnow', "{}"],
          ["4", "left out", "{}"],
        ]
        const fields = [computedField("id", 23), computedField("note"), computedField("tags", 1009)]
        const { ui, grid, go, run, copied } = await open(
          { rowCount: 4, fields, content: (row, column) => values[row]?.[column] ?? null },
          { columns, rows },
        )
        await go("V 2 j")
        await run(`copy ${format}`)
        assert.equal(copied(), expected)
        assert.ok(ui.screen().includes(`Copied 3 rows${as}.`), ui.screen())
        assert.equal(grid.selectedCount, 0)
      })
    }
  })
}

describe(":copy sql", () => {
  test("writes the statement that inserts the rows, with NULL and quotes", async () => {
    const ui = openUiTest({ columns: 160, rows: 50 })
    ui.app.run(() => openSample(ui.app))
    await ui.settle()
    ui.press("2", "space", ":", ..."copy", "space", ..."sql", "enter")
    await ui.settle()
    const { text } = ui.services.clipboard
    const [head, ...lines] = text.split("\n")
    assert.equal(
      head,
      "INSERT INTO public.orders (id, customer_id, status, total, currency, items, shipped_at, created_at) VALUES",
    )
    assert.equal(lines.length, 3)
    assert.match(lines[0] ?? "", /^ {2}\(1064, \d+, '\w+', [\d.]+, '\w+', '\{"qty": .*\}', .*\),$/)
    assert.match(lines[1] ?? "", /^ {2}\(1063, .*\);$/)
    assert.match(ui.screen(), /Copied 2 rows as SQL\./)
  })

  test("uses the names of the table, not those the query gives", async () => {
    const probe = openUiTest()
    const { oid } = relationOf(probe, "customers")
    const renamed = (name: string, columnNumber: number): Field => ({
      name,
      typeOid: 25,
      typeModifier: -1,
      tableOid: oid,
      columnNumber,
    })
    const { run, copied } = await open({
      rowCount: 1,
      fields: [renamed("who", 3), renamed("number", 1)],
      content: (_row, column) => ["O'Hara", "7"][column] ?? null,
    })
    await run("copy sql")
    assert.equal(copied(), "INSERT INTO public.customers (name, id) VALUES\n  ('O''Hara', 7);\n")
  })

  test("says which column to hide when the rows are not those of one table", async () => {
    const probe = openUiTest()
    const orders = relationOf(probe, "orders")
    const customers = relationOf(probe, "customers")
    const field = (relation: Relation, index: number): Field => {
      const column = relation.columns[index]
      assert.ok(column)
      return columnField(relation, column)
    }
    for (const [other, reason] of [
      [computedField("twice"), /twice is not a column of a table/],
      [field(customers, 1), /email comes from another table/],
      [field(orders, 0), /id is there twice/],
    ] as const) {
      const { ui, go, run, copied } = await open({
        rowCount: 3,
        fields: [field(orders, 0), other],
        content: (row) => String(row),
      })
      await go("space")
      await run("copy sql")
      assert.match(ui.screen(), /─ Not copied ─/)
      const message = ui.app.state.dialogs[0]?.message ?? ""
      assert.match(message, reason)
      assert.match(message, /Hide it with zc, or use csv or json\.$/)
      assert.equal(copied(), "before")
      assert.equal(kept(ui), null)
      await go("enter")
      // What it says to do works, on the rows that are still selected.
      await go("l z c")
      await run("copy sql")
      assert.equal(copied(), "INSERT INTO public.orders (id) VALUES\n  (0);\n")
    }
  })
})

test("a second press is only the end of `yy` when it comes soon", async () => {
  const { ui, go, copied } = await open({ rowCount: 5, fields: plain })
  await go("y")
  ui.advance(pressTime)
  await go("y")
  assert.equal(copied(), valueAt(0, 0))
  ui.advance(pressTime - 1)
  await go("y")
  assert.equal(copied(), tsv(0))
})

test("the format of `:copy` is checked, whatever its case", async () => {
  const { ui, run, copied } = await open({ rowCount: 5, fields: plain }, { columns: 160, rows: 50 })
  await run("copy xml")
  assert.match(ui.screen(), /There is no format "xml"\. Choose one of: csv, json, sql, tsv\./)
  ui.press("escape")
  await run("copy")
  assert.match(ui.screen(), /:copy needs more\. Type :copy <format>\./)
  assert.equal(copied(), "before")
  ui.press("escape")
  await run("copy TSV")
  assert.equal(copied(), tsv(0))
})

test("NULL has no text to copy, and its row still has", async () => {
  const { ui, go, copied } = await open({
    rowCount: 5,
    fields: plain,
    content: (_row, column) => (column === 0 ? null : ""),
  })
  await go("y")
  assert.match(ui.screen(), /NULL has no text to copy\./)
  assert.equal(copied(), "before")
  await go("y")
  assert.equal(copied(), 'c0\tc1\tc2\n\t""\t""\n')
  assert.deepEqual(new CsvParser({ delimiter: "\t" }).push(copied())[1], [null, "", ""])
  await go("j l y")
  assert.equal(copied(), "")
})

test("hidden columns are not copied, and the message says so", async () => {
  const { ui, go, copied } = await open({ rowCount: 5, fields: plain }, { columns: 160, rows: 50 })
  await go("z c y y")
  assert.equal(copied(), "c1\tc2\nr0c1\tr0c2\n")
  assert.match(ui.screen(), /Copied 1 row, without 1 hidden column\./)
})

test("the rows are kept whole to paste them, and a value does not replace them", async () => {
  const { ui, go } = await open({ rowCount: 5, fields: plain })
  assert.equal(kept(ui), null)
  await go("z c 2 y")
  await go("j y")
  const rows = kept(ui)
  assert.deepEqual(
    rows?.rows,
    [0, 1].map((row) => [0, 1, 2].map((column) => valueAt(row, column))),
  )
  assert.deepEqual(
    rows?.fields.map(({ name }) => name),
    ["c0", "c1", "c2"],
  )
  assert.deepEqual(
    rows?.sources.map(({ relation }) => relation.name),
    ["orders"],
  )
})

test("a clipboard that fails leaves the rows selected, and kept to paste them", async () => {
  const { ui, grid, go, copied } = await open(
    { rowCount: 5, fields: plain },
    { columns: 160, rows: 50 },
  )
  ui.services.clipboard.failNext(new Error("xclip is missing."))
  await go("y")
  assert.match(ui.screen(), /The value was not copied\. The system clipboard failed: xclip is miss/)
  await go("escape 2 space")
  ui.services.clipboard.failNext(new Error("xclip is missing."))
  await go("y")
  assert.match(ui.screen(), /Copied inside PostuiSQL only\. The system clipboard failed: xclip is/)
  assert.equal(grid.selectedCount, 2)
  assert.equal(kept(ui)?.rows.length, 2)
  await go("escape")
  ui.advance(pressTime)
  await go("y")
  assert.equal(copied(), tsv(0, 1))
})

test("rows are copied as JSON with their types when their connection is left meanwhile", async () => {
  const fields = [computedField("id", 23), computedField("tags", 1009)]
  const content = (_row: number, column: number) => ["1", "{a,b}"][column] ?? null
  const { ui, copied } = await open({ rowCount: 5, fields, content })
  ui.press(":", ..."copy", "space", ..."json", "enter")
  ui.update((state) => {
    state.session.connection = null
  })
  await ui.settle()
  assert.equal(copied(), '[{"id":1,"tags":["a","b"]}]\n')
})

describe("rows that are not loaded", () => {
  test("are read, then copied", async () => {
    const { ui, source, go, copied } = await open({ rowCount: 5000, fields: plain })
    await go("j 1 0 0 0 y y")
    assert.equal(copied(), tsv(...Array.from({ length: 1000 }, (_, index) => index + 1)))
    assert.match(ui.screen(), /Copied 1,000 rows\./)
    source.pause()
    ui.press("3", "0", "0", "0", "G", "y")
    assert.match(ui.screen(), /Reading the row/)
    source.resume()
    await ui.settle()
    assert.equal(copied(), valueAt(2999, 0))
  })

  test("are not copied past the end", async () => {
    const { ui, go, copied } = await open({ rowCount: 3, fields: plain })
    await go("j 9 y y")
    assert.equal(copied(), tsv(1, 2))
    assert.match(ui.screen(), /Copied 2 rows\./)
  })

  test("can be given up, or fail to be read", async () => {
    const { ui, source, go, copied } = await open({ rowCount: 5000, fields: plain })
    source.pause()
    ui.press("9", "0", "0", "y", "ctrl+c")
    source.resume()
    await ui.settle()
    assert.deepEqual(ui.app.state.notifications, [])
    ui.advance(pressTime)
    source.failNext(new Error("The server closed the connection."))
    await go("9 0 0 y")
    assert.match(ui.screen(), /The server closed the connection\./)
    assert.equal(copied(), "before")
  })

  test("are limited, and wait for the end of the count", async () => {
    const { ui, source, go, copied } = await open(
      { rowCount: 50_000, fields: plain },
      { columns: 160, rows: 50 },
    )
    await go("1 0 0 0 1 y")
    assert.match(ui.screen(), /Too many rows: select at most 10,000\./)
    await go("escape")
    source.pause()
    ui.press("G", "y")
    assert.match(ui.screen(), /Wait until the rows are counted\./)
    source.resume()
    await ui.settle()
    assert.equal(copied(), "before")
    await go("y")
    assert.equal(copied(), valueAt(49_999, 0))
  })
})

test("the last copy wins over one that is still reading its rows", async () => {
  const { ui, source, go, copied } = await open({ rowCount: 5000, fields: plain })
  source.pause()
  ui.press("9", "0", "0", "y", "j", "y")
  source.resume()
  await ui.settle()
  assert.equal(copied(), valueAt(1, 0))
  assert.deepEqual(
    ui.app.state.notifications.map((one) => one.message),
    ["Copied the value."],
  )
  await go("j y")
  assert.equal(copied(), valueAt(2, 0))
})

test("without rows, or without a result, nothing is copied", async () => {
  const { ui, go, run, copied } = await open({ rowCount: 0, fields: plain })
  for (const keys of ["y", "y", "3 y"]) {
    await go(keys)
    assert.match(ui.screen(), /There are no rows to copy\./)
  }
  ui.update((state) => {
    state.grid = null
    state.notifications = []
  })
  await go("y")
  await run("copy csv")
  assert.match(ui.screen(), /There are no rows to copy\. Run a state/)
  assert.equal(copied(), "before")
})
