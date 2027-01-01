import assert from "node:assert/strict"
import { resolve } from "node:path"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { fakeColumn, fakeTable } from "../../core/fakes/index.ts"
import { ConnectionError, type RelationRef } from "../../core/index.ts"
import { openSample } from "../demo.ts"
import { importCsv } from "./import.ts"
import { pathOf } from "./path.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/import/import.test.ts
const asText = { serializers: [(value: string) => value] }

const sizes = [
  [80, 24],
  [160, 50],
] as const

const customers: RelationRef = { schema: "public", name: "customers" }

const hints = (ui: UiTest) => ui.terminal.screen().at(-1)?.trim() ?? ""
const message = (ui: UiTest) => ui.app.state.notifications.at(0)?.message
const count = (ui: UiTest) => ui.services.shop.records("customers").length

/** The lines of the dialog and its border, without what is around it. */
function dialogLines(ui: UiTest): readonly string[] {
  const lines = ui.terminal.screen()
  const title = /╭─ (?:Import|Columns to)/
  const top = lines.findIndex((line) => title.test(line))
  const left = lines[top]?.search(title) ?? -1
  assert.ok(left >= 0, `No dialog in:\n${lines.join("\n")}`)
  const right = lines[top]?.indexOf("╮", left) ?? -1
  const bottom = lines.findIndex((line, row) => row > top && line.charAt(left) === "╰")
  return lines.slice(top, bottom + 1).map((line) => line.slice(left, right + 1))
}

/** What the dialog says, without its border and its line breaks. */
function dialogText(ui: UiTest): string {
  const inside = dialogLines(ui).slice(1, -1)
  return inside
    .map((line) => line.slice(1, -1))
    .join(" ")
    .replace(/\s+/g, " ")
}

interface ImportTest {
  text: string
  relation?: RelationRef
  readOnly?: boolean
  columns?: number
  rows?: number
}

/** Opens the app on the sample data, and imports a file with that text. */
async function start({ text, relation = customers, readOnly = false, columns, rows }: ImportTest) {
  const ui = openUiTest({ columns: columns ?? 80, rows: rows ?? 24 })
  await ui.settle()
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  const opened = ui.services.connections.current
  assert.ok(opened !== null)
  const connection = readOnly
    ? await ui.services.connections.connect({ ...opened.target, readOnly }, null)
    : opened
  ui.services.files.contents.set(resolve("people.csv"), text)
  ui.app.run(() => importCsv(ui.app, connection, relation, "people.csv"))
  return ui
}

/** A file with that many customers. */
function people(count: number, change: (row: number, line: string) => string = (_, line) => line) {
  const lines = Array.from({ length: count }, (_, index) => {
    const id = 9001 + index
    return change(index + 1, `${id},p${id}@example.com,Person ${id},FR,true`)
  })
  return ["id,email,name,country,vip", ...lines].join("\n")
}

for (const [columns, rows] of sizes) {
  describe(`at ${columns}x${rows}`, () => {
    test("the first rows are shown before anything is written", async (t) => {
      const ui = await start({ text: people(1200), columns, rows })
      await ui.settle()
      t.assert.snapshot(dialogLines(ui).join("\n"), asText)
      const before = count(ui)
      assert.match(ui.screen(), /Import into public\.customers/)
      assert.match(dialogText(ui), /1,200 rows of people\.csv will be added to public\.customers\./)
      assert.match(ui.screen(), /Column +Row 1 +Row 2/)
      assert.match(ui.screen(), /name +Person 9001 +Person 9002/)
      assert.match(dialogText(ui), /Left to their default: tags, created_at\./)
      ui.press("enter")
      await ui.settle()
      assert.equal(count(ui), before + 1200)
      assert.equal(message(ui), "1,200 rows imported into public.customers.")
      assert.equal(ui.services.shop.records("customers").at(-1)?.email, "p10200@example.com")
    })

    test("a value that cannot be imported is marked, and only closing is left", async (t) => {
      const text = people(3, (row, line) => (row === 2 ? "x,,B,FRA,maybe" : line))
      const ui = await start({ text, columns, rows })
      const before = count(ui)
      await ui.settle()
      t.assert.snapshot(dialogLines(ui).join("\n"), asText)
      assert.match(ui.screen(), /id +9001 +✗ x/)
      assert.match(ui.screen(), /email .*✗ NULL/)
      assert.match(ui.screen(), /country +FR +✗ FRA/)
      assert.match(dialogText(ui), /Row 2, column id: "x" is not a valid bigint\./)
      assert.match(dialogText(ui), /3 other values cannot be imported either\./)
      ui.press("y", "enter")
      await ui.settle()
      assert.doesNotMatch(ui.screen(), /Import into/)
      assert.equal(count(ui), before)
    })
  })
}

test("unknown headers are listed, and skipped only when the user agrees", async () => {
  const text = "id,colour,email,name,country,size\n9001,red,a@b.c,Ada,FR,3"
  for (const key of ["n", "y"]) {
    const ui = await start({ text })
    const before = count(ui)
    await ui.settle()
    assert.match(
      dialogText(ui),
      /people\.csv has 2 columns that are not in public\.customers: colour, size\. Go on without them\?/,
    )
    ui.press(key)
    await ui.settle()
    if (key === "n") {
      assert.doesNotMatch(ui.screen(), /Import into/)
      assert.deepEqual(ui.app.state.notifications, [])
      continue
    }
    assert.match(dialogText(ui), /Skipped in the file: colour, size\./)
    assert.equal(count(ui), before)
    ui.press("enter")
    await ui.settle()
    assert.equal(count(ui), before + 1)
    assert.equal(ui.services.shop.records("customers").at(-1)?.email, "a@b.c")
  }
})

test("a column that needs a value and is not in the file is told", async () => {
  const ui = await start({ text: "id,email\n9001,a@b.c" })
  await ui.settle()
  assert.match(dialogText(ui), /the table needs a value: name, country\. The import fails unless/)
})

test("Escape at the preview writes nothing", async () => {
  const ui = await start({ text: people(3) })
  const before = count(ui)
  await ui.settle()
  ui.press("escape")
  await ui.settle()
  assert.equal(count(ui), before)
  assert.deepEqual(ui.app.state.notifications, [])
})

test("a row that is refused is reported with its column, and nothing is written", async () => {
  const text = people(900, (row, line) => (row === 700 ? "9999,a@b.c,,FR,true" : line))
  const ui = await start({ text })
  const before = count(ui)
  await ui.settle()
  ui.press("enter")
  await ui.settle()
  assert.match(ui.screen(), /Import failed/)
  assert.match(dialogText(ui), /Row 700, column name: null value in column "name"/)
  assert.match(dialogText(ui), /Nothing was written\./)
  assert.equal(count(ui), before)
  ui.press("enter")
  await ui.settle()
  assert.deepEqual(ui.app.state.notifications, [])
})

test("the progress is shown, and Ctrl+c cancels", async () => {
  const ui = await start({ text: people(1200), columns: 160, rows: 50 })
  const before = count(ui)
  await ui.settle()
  ui.services.data.pause()
  ui.press("enter")
  await new Promise((done) => setImmediate(done))
  ui.terminal.settle()
  assert.match(hints(ui), / Importing 0 of 1,200 rows · Ctrl\+c cancel$/)
  ui.press("ctrl+c")
  await ui.settle()
  assert.equal(message(ui), "The import was cancelled. Nothing was written.")
  assert.equal(count(ui), before)
})

for (const [columns, rows] of sizes) {
  test(`a table that cannot undo a change says what stays, at ${columns}x${rows}`, async () => {
    const ui = openUiTest({ columns, rows })
    await ui.settle()
    ui.app.run(() => openSample(ui.app))
    await ui.settle()
    const { catalog, connections, data, files } = ui.services
    const { current } = connections
    assert.ok(current !== null)
    const refresh = catalog.refresh.bind(catalog)
    catalog.refresh = async (connection) => {
      const snapshot = await refresh(connection)
      const relations = snapshot.relations.map((one) => ({ ...one, withoutRollback: "MyISAM" }))
      return { ...snapshot, relations }
    }
    let written = 1
    data.importRows = async () => ({
      ok: false,
      firstRow: written + 1,
      lastRow: written + 1,
      column: "id",
      message: "It is there already.",
      written,
    })
    files.contents.set(resolve("people.csv"), people(3))
    for (const expected of [
      /Row 2, column id: It is there already\. The table cannot undo what was written: the first 1 row of the file stayed\. Remove it from the file before you import the rest\./,
      /Row 3, column id: It is there already\. .*the first 2 rows of the file stayed\. Remove them from/,
    ]) {
      ui.app.run(() => importCsv(ui.app, current, customers, "people.csv"))
      await ui.settle()
      assert.match(
        dialogText(ui),
        /MyISAM cannot undo what it wrote in this table: if a row is refused, those before it stay\./,
      )
      ui.press("enter")
      await ui.settle()
      assert.match(dialogText(ui), expected)
      assert.doesNotMatch(dialogText(ui), /Nothing was written/)
      ui.press("enter")
      await ui.settle()
      written++
    }
  })
}

test("a lost connection is explained in a dialog", async () => {
  const ui = await start({ text: people(1) })
  await ui.settle()
  ui.services.data.failNext(new ConnectionError("lost", "The connection to the server was lost."))
  ui.press("enter")
  await ui.settle()
  assert.match(dialogText(ui), /The connection to the server was lost\./)
})

test("a read-only profile is refused before the file is read", async () => {
  const ui = await start({ text: people(1), readOnly: true })
  ui.services.files.failNext(new Error("It was read."))
  await ui.settle()
  assert.match(dialogText(ui), /This profile is read-only, so nothing can be imported\./)
})

test("a table of the system is refused with the name of the engine", async () => {
  const ui = openUiTest({ columns: 160, rows: 50 })
  await ui.settle()
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  const { current } = ui.services.connections
  assert.ok(current !== null)
  const schema = "pg_catalog"
  ui.services.shop.tables.push(
    fakeTable({
      oid: 1249,
      schema,
      name: "pg_class",
      columns: [fakeColumn("oid", "bigint")],
      rows: [],
    }),
  )
  ui.services.files.contents.set(resolve("people.csv"), "oid\n1")
  ui.app.run(() => importCsv(ui.app, current, { schema, name: "pg_class" }, "people.csv"))
  await ui.settle()
  assert.match(
    dialogText(ui),
    /pg_catalog\.pg_class belongs to PostgreSQL itself\. Nothing was imported\./,
  )
})

test("a file or a table that cannot be used is refused with the reason", async () => {
  const revenue: RelationRef = { schema: "public", name: "v_monthly_revenue" }
  const cases: readonly (readonly [ImportTest, RegExp])[] = [
    [{ text: "" }, /has no rows to import\./],
    [{ text: "id,name\n" }, /has no rows to import\./],
    [{ text: 'id,name\n1,"open' }, /The quote opened on line 2 of the CSV is never closed\./],
    [{ text: "a,b\n1,2" }, /No column of the file can be written to customers\./],
    [{ text: "id,ID\n1,2" }, /has the column id twice\./],
    [{ text: "id,name\n1,a\n2" }, /Row 2 of people\.csv has 1 value and the header has 2\./],
    [{ text: "id\n1", relation: revenue }, /is a view\. Open the table/],
    [
      { text: "id\n1", relation: { schema: "public", name: "gone" } },
      /public\.gone no longer exists\./,
    ],
  ]
  for (const [options, reason] of cases) {
    const ui = await start(options)
    await ui.settle()
    assert.match(dialogText(ui), reason)
    assert.match(ui.screen(), /\[ Close \]/)
  }
})

test("a file that does not exist is named", async () => {
  const ui = await start({ text: "" })
  await ui.settle()
  ui.press("enter")
  const connection = ui.services.connections.current
  assert.ok(connection !== null)
  ui.app.run(() => importCsv(ui.app, connection, customers, "/tmp/nope.csv"))
  await ui.settle()
  assert.match(dialogText(ui), /There is no file .*nope\.csv\. Check the path/)
})

test("a path starts from the working directory, and the home folder is left to the file service", () => {
  assert.equal(pathOf(" a b.csv "), resolve("a b.csv"))
  assert.equal(pathOf('"/data/a.csv"'), resolve("/data/a.csv"))
  assert.equal(pathOf("~/a.csv"), "~/a.csv")
  assert.equal(pathOf("~old/a.csv"), resolve("~old/a.csv"))
})

test(":import adds the rows of a file to the open table", async () => {
  const ui = openUiTest()
  await ui.settle()
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  const before = ui.services.shop.records("orders").length
  const rows = "customer_id,status,total,currency,items\n1,paid,12.50,EUR,[]"
  ui.services.files.contents.set(resolve("my orders.csv"), rows)
  ui.press(":")
  ui.terminal.type("import my orders.csv")
  ui.press("enter")
  await ui.settle()
  assert.match(dialogText(ui), /1 row of my orders\.csv will be added to public\.orders\./)
  ui.press("enter")
  await ui.settle()
  assert.equal(message(ui), "1 row imported into public.orders.")
  assert.equal(ui.services.shop.records("orders").length, before + 1)
})

test(":import needs an open table and a path", async () => {
  const ui = openUiTest()
  await ui.settle()
  ui.press(":")
  ui.terminal.type("import a.csv")
  ui.press("enter")
  assert.equal(message(ui), "Open the table to import into, then type :import again.")
  assert.deepEqual(ui.app.state.dialogs, [])
  ui.press("escape", ":")
  ui.terminal.type("import")
  ui.press("enter")
  assert.match(message(ui) ?? "", /<path>/)
})

test(":import is refused on a read-only profile, before anything is read", async () => {
  const ui = openUiTest()
  await ui.settle()
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  const { value } = await ui.services.config.profiles.list()
  ui.app.state.profile = value.find(({ readOnly }) => readOnly) ?? null
  ui.services.files.failNext(new Error("It was read."))
  ui.press(":")
  ui.terminal.type("import a.csv")
  ui.press("enter")
  await ui.settle()
  assert.match(message(ui) ?? "", /^This profile is read-only\./)
  assert.deepEqual(ui.app.state.dialogs, [])
})
