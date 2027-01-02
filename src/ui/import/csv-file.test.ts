import assert from "node:assert/strict"
import { resolve } from "node:path"
import { describe, test } from "node:test"
import { openUiTest } from "../../../test/helpers/ui.ts"
import { FakeFiles } from "../../core/fakes/index.ts"
import { allRows, type Row } from "../../core/index.ts"
import { CsvError } from "../../io/csv.ts"
import { openSample } from "../demo.ts"
import { examineCsv, rowsOfCsv } from "./csv-file.ts"
import { importCsv } from "./import.ts"

const path = "/data/people.csv"

/** A disk with one file. A fake one gives it 1,000 characters at a time. */
function diskWith(text: string): FakeFiles {
  const files = new FakeFiles()
  files.contents.set(path, text)
  return files
}

/** The text of a file of two columns with that many rows, which have a line break in them. */
function numbered(count: number): string {
  const lines = Array.from({ length: count }, (_, index) => `${index + 1},"n\n${index + 1}"`)
  return ["id,name", ...lines].join("\n")
}

describe("examineCsv", () => {
  test("counts the rows and keeps the first ones", async () => {
    const { header, first, total, uneven } = await examineCsv(diskWith(numbered(700)), path, 2)
    assert.deepEqual(header, ["id", "name"])
    assert.deepEqual(first, [
      ["1", "n\n1"],
      ["2", "n\n2"],
    ])
    assert.equal(total, 700)
    assert.equal(uneven, null)
  })

  test("finds the first uneven row, wherever it is", async () => {
    for (const row of [1, 2, 650]) {
      const lines = Array.from({ length: 700 }, (_, index) => (index + 1 >= row ? "1,2,3" : "1,2"))
      const files = diskWith(["a,b", ...lines].join("\n"))
      assert.deepEqual((await examineCsv(files, path, 2)).uneven, { row, values: 3 })
    }
  })

  test("refuses a file that is missing, empty or malformed at its end", async () => {
    await assert.rejects(examineCsv(new FakeFiles(), path, 2), /There is no file .*people\.csv/)
    for (const text of ["", "a,b", "a,b\n", "\n\n"]) {
      await assert.rejects(examineCsv(diskWith(text), path, 2), /has no rows to import/)
    }
    await assert.rejects(examineCsv(diskWith(`${numbered(700)}\n1,"x`), path, 2), CsvError)
  })
})

describe("rowsOfCsv", () => {
  const positions = [1, 0]

  test("gives the columns asked for, as many times as it is read", async () => {
    const files = diskWith(numbered(700))
    const source = rowsOfCsv(files, path, await examineCsv(files, path, 2), positions)
    const expected = Array.from({ length: 700 }, (_, index): Row => {
      return [`n\n${index + 1}`, `${index + 1}`]
    })
    assert.deepEqual(allRows(source), expected)
    assert.deepEqual(allRows(source), expected)
  })

  test("refuses a file that is no longer the same", async () => {
    for (const text of [
      numbered(699),
      numbered(701),
      numbered(700).replace("id,name", "name,id"),
      `${numbered(699)}\n1,2,3`,
      "",
      null,
    ]) {
      const files = diskWith(numbered(700))
      const source = rowsOfCsv(files, path, await examineCsv(files, path, 2), positions)
      if (text === null) {
        files.contents.delete(path)
      } else {
        files.contents.set(path, text)
      }
      assert.throws(() => allRows(source), /people\.csv has changed since/, String(text))
    }
  })
})

test("a file that changes after the preview is not imported", async () => {
  const ui = openUiTest()
  await ui.settle()
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  const { connections, files, shop } = ui.services
  const { current } = connections
  assert.ok(current !== null)
  const before = shop.records("customers").length
  const text = "id,email,name,country\n9001,a@b.c,Ada,FR"
  // The message has the whole path. That of the current folder would cut its lines elsewhere on each machine.
  const file = resolve(path)
  files.contents.set(file, text)
  const customers = { schema: "public", name: "customers" }
  ui.app.run(() => importCsv(ui.app, current, customers, path))
  await ui.settle()
  assert.match(ui.screen(), /1 row of people\.csv will be added/)
  files.contents.set(file, `${text}\n9002,b@b.c,Bob,FR`)
  ui.press("enter")
  await ui.settle()
  assert.match(ui.screen(), /Import failed/)
  assert.match(ui.screen(), /changed since its/)
  assert.equal(shop.records("customers").length, before)
})
