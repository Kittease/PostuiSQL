import assert from "node:assert/strict"
import { join, resolve } from "node:path"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { computedField } from "../../core/fakes/database.ts"
import { CsvParser } from "../../io/csv.ts"
import { focusPanel, openObject } from "../actions.ts"
import { openSample } from "../demo.ts"

const sizes = [
  [80, 24],
  [160, 50],
] as const

interface ExportTest {
  readonly ui: UiTest
  /** Presses the keys, written as for a binding, and waits for what they start. */
  readonly go: (keys: string) => Promise<void>
  /** Types a command after `:`, and waits for its end or for a dialog. */
  readonly run: (command: string) => Promise<void>
  /** The rows of a CSV file in the working directory, with its header. */
  readonly csv: (name: string) => readonly (readonly (string | null)[])[]
  /** What the status line has to say, the last message first. */
  readonly message: () => string | undefined
}

/** What the dialog says above its fields and its buttons. */
const dialogText = (ui: UiTest) => ui.app.state.dialogs[0]?.message ?? ""

/** Types a text in what has the focus. */
function type(ui: UiTest, text: string): void {
  ui.press(...[...text].map((char) => (char === " " ? "space" : char)))
}

/** The app with the orders of the sample data in the Results tab, which has the focus. */
async function open(size: { columns?: number; rows?: number } = {}): Promise<ExportTest> {
  const ui = openUiTest(size)
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  const go = async (keys: string) => {
    ui.press(...keys.split(" "))
    await ui.settle()
  }
  const run = async (command: string) => {
    ui.press(":")
    type(ui, command)
    await go("enter")
  }
  const csv = (name: string) => {
    const text = ui.services.files.contents.get(resolve(name))
    assert.ok(text !== undefined, `No ${name}: ${[...ui.services.files.contents.keys()]}`)
    return new CsvParser().push(text)
  }
  return { ui, go, run, csv, message: () => ui.app.state.notifications.at(-1)?.message }
}

const orders = (ui: UiTest) => ui.services.shop.records("orders")
/** The files on the disk, without those the app keeps for itself. */
const written = (ui: UiTest) =>
  [...ui.services.files.contents.keys()].filter((path) => !/[\\/]\.postuisql[\\/]/.test(path))

for (const [columns, rows] of sizes) {
  describe(`at ${columns}x${rows}`, () => {
    test("every row is written where the user says, orders.csv unless changed", async () => {
      const { ui, go, run, csv, message } = await open({ columns, rows })
      await run("export csv")
      assert.match(ui.screen(), /─ Export every row as CSV ─/)
      assert.match(ui.screen(), /│ .*orders\.csv +.*│/)
      assert.match(dialogText(ui), /A relative path starts from .+/)
      await go("enter")
      const [header, ...lines] = csv("orders.csv")
      assert.deepEqual(header?.slice(0, 3), ["id", "customer_id", "status"])
      assert.deepEqual(
        lines.map(([id]) => id),
        orders(ui).map(({ id }) => id),
      )
      assert.ok(lines.length > 60)
      assert.equal(message(), `Exported ${lines.length} rows to orders.csv.`)
      assert.match(ui.screen(), /Exported 64 rows to orders\.csv\./)
      assert.equal(ui.services.files.writing, 0)
    })

    test("a file is only replaced once the user agrees", async () => {
      const { ui, go, run, csv, message } = await open({ columns, rows })
      ui.services.files.contents.set(resolve("a b.csv"), "precious")
      await run("export csv a b.csv")
      assert.match(ui.screen(), /─ Replace the file\? ─/)
      assert.match(ui.screen(), /a b\.csv already exists\./)
      // Enter alone keeps it, and another name can be given.
      await go("enter")
      assert.equal(ui.services.files.contents.get(resolve("a b.csv")), "precious")
      assert.match(ui.screen(), /a b\.csv is kept\. Choose another name\./)
      await go("escape")
      assert.deepEqual(ui.app.state.dialogs, [])
      assert.deepEqual(written(ui), [resolve("a b.csv")])
      await run("export csv a b.csv")
      await go("y")
      assert.equal(csv("a b.csv").length, orders(ui).length + 1)
      assert.equal(message(), `Exported ${orders(ui).length} rows to a b.csv.`)
    })
  })
}

describe("a selection", () => {
  for (const [keys, places] of [
    ["space j space", [0, 2]],
    ["j V 2 j", [1, 2, 3]],
    ["2 space 2 j V k", [0, 1, 3, 4]],
  ] as const) {
    test(`made with ${keys} is what is written, and nothing else`, async () => {
      const { ui, go, run, csv, message } = await open()
      const ids = orders(ui).map(({ id }) => id)
      await go(keys)
      await run("export csv some.csv")
      assert.deepEqual(
        csv("some.csv")
          .slice(1)
          .map(([id]) => id),
        places.map((place) => ids[place]),
      )
      assert.equal(message(), `Exported ${places.length} rows to some.csv.`)
      assert.equal(ui.app.state.grid?.selectedCount, 0)
      assert.match(ui.screen(), / NORMAL /)
    })
  }

  test("is told in the question, and stays when the user cancels", async () => {
    const { ui, go, run } = await open()
    await go("3 space")
    await run("export json")
    assert.match(ui.screen(), /─ Export 3 selected rows as JSON ─/)
    assert.match(ui.screen(), /orders\.json/)
    await go("escape")
    assert.equal(ui.app.state.grid?.selectedCount, 3)
    assert.deepEqual(written(ui), [])
  })
})

describe("the formats", () => {
  test("json gives one object for each row", async () => {
    const { ui, run } = await open()
    await run("export JSON out/all.json")
    const text = ui.services.files.contents.get(resolve("out/all.json")) ?? ""
    const rows: { id: number }[] = JSON.parse(text)
    assert.deepEqual(
      rows.map(({ id }) => String(id)),
      orders(ui).map(({ id }) => id),
    )
  })

  test("sql gives the statement that inserts the rows, without the hidden columns", async () => {
    const { ui, go, run, message } = await open()
    await go("l z c 0 2 space")
    await run("export sql two.sql")
    const text = ui.services.files.contents.get(resolve("two.sql")) ?? ""
    assert.match(text, /^INSERT INTO public\.orders \(id, status, total, [^)]+\) VALUES\n/)
    assert.equal(text.split("\n").length, 4)
    assert.equal(message(), "Exported 2 rows to two.sql, without 1 hidden column.")
  })

  test("sql is refused before the path is asked when the rows are of no table", async () => {
    const { ui, go, run } = await open()
    const answer = { fields: [computedField("n", 23)], rows: [["1"]] }
    ui.services.shop.respond("select 1 as n", answer)
    openObject(ui.app.state, { kind: "query", title: "sales/by month" }, "select 1 as n")
    focusPanel(ui.app.state, "sql")
    await go("enter")
    await run("export sql")
    assert.match(ui.screen(), /─ Not exported ─/)
    assert.match(dialogText(ui), /n is not a column of a table/)
    await go("enter")
    // The name of a query is not a path.
    await run("export csv")
    await go("enter")
    assert.equal(ui.services.files.contents.get(resolve("sales-by month.csv")), "n\n1\n")
    ui.app.state.open = { kind: "snippet", scope: "user", name: "one-row" }
    await run("export csv")
    await go("enter")
    assert.equal(ui.services.files.contents.get(resolve("one-row.csv")), "n\n1\n")
  })

  test("suggests the name of the buffer it was asked in", async () => {
    const { ui } = await open()
    ui.press(":")
    ui.terminal.type("export csv")
    ui.press("enter")
    ui.update((state) => openObject(state, { kind: "query", title: "other" }, "select 1"))
    await ui.settle()
    assert.match(ui.screen(), /│ .*orders\.csv +.*│/)
  })

  test("another one is refused with the list", async () => {
    const { ui, run, message } = await open({ columns: 160, rows: 50 })
    await run("export xml out.xml")
    assert.equal(message(), 'There is no format "xml". Choose one of: csv, json, sql.')
    ui.press("escape")
    await run("export")
    assert.match(message() ?? "", /:export needs more\./)
    assert.deepEqual(written(ui), [])
  })
})

test("a folder is not a file: the name is asked, inside it", async () => {
  const { ui, go, run, csv } = await open()
  ui.services.files.contents.set(resolve("out/kept"), "")
  await run("export csv out")
  assert.match(ui.screen(), /out is a folder\. Add the name of a file\./)
  await go("enter")
  assert.equal(csv(join("out", "orders.csv")).length, orders(ui).length + 1)
})

test("a file that is created during the export is not replaced without asking", async () => {
  const { ui, go, run, csv, message } = await open({ columns: 160, rows: 50 })
  const { files } = ui.services
  const path = resolve("all.csv")
  const openWriter = files.openWriter.bind(files)
  files.openWriter = (name) => {
    files.contents.set(path, "of another program")
    return openWriter(name)
  }
  await run("export csv all.csv")
  assert.match(dialogText(ui), /all\.csv was created during the export\./)
  await go("n")
  assert.equal(files.contents.get(path), "of another program")
  assert.equal(message(), "all.csv is kept. The rows were not exported.")
  assert.equal(files.writing, 0)
  files.contents.delete(path)
  await run("export csv all.csv")
  await go("y")
  assert.equal(csv("all.csv").length, orders(ui).length + 1)
})

test("the rows are counted while they are written, and Ctrl+c leaves no file", async () => {
  const { ui, go, run, csv, message } = await open({ columns: 160, rows: 50 })
  const { files } = ui.services
  files.contents.set(resolve("all.csv"), "before")
  await run("export csv all.csv")
  let parts = 0
  files.pause()
  ui.press("y")
  const until = async (shown: RegExp) => {
    for (let turn = 0; turn < 1000 && !shown.test(ui.screen()); turn++) {
      await new Promise<void>((done) => setImmediate(done))
      ui.terminal.settle()
    }
    assert.match(ui.screen(), shown)
  }
  // The file, its first line, then each page of rows.
  while (parts < 4) {
    parts++
    files.resume()
    files.pause()
    await new Promise<void>((done) => setImmediate(done))
  }
  await until(/Exporting \d+ of ~?\d+ rows to all\.csv .*cancel/)
  ui.press("ctrl+c")
  files.resume()
  await ui.settle()
  assert.equal(message(), "The export was cancelled. No file was written.")
  assert.equal(files.contents.get(resolve("all.csv")), "before")
  assert.equal(files.writing, 0)
  // Nothing is held: the same export works.
  await run("export csv all.csv")
  await go("y")
  assert.equal(csv("all.csv").length, orders(ui).length + 1)
})

test("a disk that fails is told in a dialog, and nothing is left", async () => {
  const { ui, go, run } = await open()
  const { files } = ui.services
  files.pause()
  ui.press(":")
  type(ui, "export csv all.csv")
  ui.press("enter")
  files.failNext(new Error("Could not save all.csv: no space left on device"))
  files.resume()
  await ui.settle()
  assert.match(ui.screen(), /─ Export failed ─/)
  assert.match(dialogText(ui), /no space left on device\. No file was written\./)
  assert.equal(files.writing, 0)
  await go("enter")
  assert.deepEqual(written(ui), [])
  await run("export csv all.csv")
  assert.deepEqual(written(ui), [resolve("all.csv")])
})

test("the rows a statement returned are written without running it again", async () => {
  const { ui, go, run, message } = await open({ columns: 160, rows: 50 })
  const sql = "update orders set total = 0 returning id"
  const rows = Array.from({ length: 1001 }, (_, index) => [String(index)])
  ui.services.shop.respond(sql, { fields: [computedField("id", 20)], rows, command: "UPDATE 1001" })
  openObject(ui.app.state, { kind: "query", title: "scratch" }, sql)
  focusPanel(ui.app.state, "sql")
  await go("enter")
  if (ui.app.state.dialogs.length > 0) {
    await go("y")
  }
  const ran = () =>
    (ui.services.connections.current?.statements ?? []).filter((one) => one.startsWith("update"))
  assert.equal(ran().length, 1)
  await run("export csv ids.csv")
  assert.equal(ran().length, 1)
  assert.equal(
    message(),
    "Exported 1,000 rows to ids.csv. The statement returned more, which were not kept.",
  )
})

test("nothing is exported without rows on the screen", async () => {
  const ui = openUiTest({ columns: 160, rows: 50 })
  await ui.settle()
  ui.press(":")
  type(ui, "export csv out.csv")
  ui.press("enter")
  await ui.settle()
  assert.match(ui.screen(), /There are no rows to export\. Run a statement first\./)
  assert.deepEqual(written(ui), [])
})
