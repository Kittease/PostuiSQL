// Checks that no merge wove two sections of a document into one another, as happened to docs/spec.md:
// a section then starts in the middle of a drawing or a paragraph, or has the subsections of two.
// Nor that it kept two versions of one row of a table, as happened to its keys.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, test } from "node:test"

/** What is wrong with the headings and the blocks of code of a document, one sentence for each. */
function mistakesIn(document: string): string[] {
  const lines = document.split("\n")
  const mistakes: string[] = []
  let opened = 0
  let section = ""
  let subsections = new Set<string>()
  for (const [index, line] of lines.entries()) {
    const number = index + 1
    if (/^\s*```/.test(line)) {
      opened = opened === 0 ? number : 0
      continue
    }
    // One "#" alone is a comment in an example of TOML or of a shell.
    if (!/^#{2,} /.test(line)) continue
    if (opened !== 0) mistakes.push(`${number}: "${line}" is in the block of line ${opened}`)
    if ((lines[index - 1] ?? "") !== "" || (lines[index + 1] ?? "") !== "") {
      mistakes.push(`${number}: "${line}" has no empty line before or after it`)
    }
    if (line.startsWith("## ")) {
      section = line
      subsections = new Set()
    } else if (line.startsWith("### ")) {
      if (subsections.has(line)) mistakes.push(`${number}: "${section}" has "${line}" twice`)
      subsections.add(line)
    }
  }
  if (opened !== 0) mistakes.push(`${opened}: the block is never closed`)
  return mistakes
}

/** The tables that can rightly have a first cell twice, by the name that a mistake gives them, and why. */
const repeating: ReadonlyMap<string, string> = new Map()

/** The rows of a table that start as an earlier one of the same table, one sentence for each. */
function repeatedRowsIn(document: string, allowed: ReadonlyMap<string, string>): string[] {
  const mistakes: string[] = []
  let inCode = false
  let heading = ""
  let table: { name: string; rows: Map<string, number> } | null = null
  for (const [index, line] of document.split("\n").entries()) {
    const number = index + 1
    if (/^\s*```/.test(line)) inCode = !inCode
    if (!inCode && /^#{2,} /.test(line)) heading = line
    if (inCode || !/^\s*\|/.test(line)) {
      table = null
      continue
    }
    // A "|" inside a cell is written "\|".
    const cell = (line.split(/(?<!\\)\|/)[1] ?? "").trim()
    if (table === null) {
      table = { name: `${heading} › ${cell}`, rows: new Map() }
      continue
    }
    // An empty cell goes on with the row above.
    if (cell === "" || allowed.has(table.name)) continue
    const earlier = table.rows.get(cell)
    if (earlier === undefined) table.rows.set(cell, number)
    else mistakes.push(`${number}: "${table.name}" has "${cell}" already, at line ${earlier}`)
  }
  return mistakes
}

describe("the sections of a document", () => {
  for (const path of ["docs/spec.md", "CLAUDE.md"]) {
    test(`those of ${path} are whole`, () => {
      const document = readFileSync(new URL(`../${path}`, import.meta.url), "utf8")
      assert.deepEqual(
        mistakesIn(document),
        [],
        "A merge can have mixed two sections. Put each one back whole, one after the other.",
      )
    })
  }

  test("two sections that follow one another are right", () => {
    const document = [
      ...["## Tables", "", "```toml", "# a comment", "```", "", "### In the code", "", "One.", ""],
      ...["## Backups", "", "### In the code", "", "Two.", ""],
    ]
    assert.deepEqual(mistakesIn(document.join("\n")), [])
  })

  test("a section that starts in the middle of another one is found", () => {
    const document = ["## Tables", "", "At 80x24:", "## Backups", "", "```", "## Sessions", "", "│"]
    assert.deepEqual(mistakesIn(document.join("\n")), [
      '4: "## Backups" has no empty line before or after it',
      '7: "## Sessions" is in the block of line 6',
      '7: "## Sessions" has no empty line before or after it',
      "6: the block is never closed",
    ])
  })

  test("a section with the subsections of two is found", () => {
    const document = ["## Tables", "", "### In the code", "", "One.", "", "### In the code", ""]
    assert.deepEqual(mistakesIn(document.join("\n")), [
      '7: "## Tables" has "### In the code" twice',
    ])
  })
})

describe("the tables of a document", () => {
  for (const path of ["docs/spec.md", "CLAUDE.md"]) {
    test(`no row of ${path} is there twice`, () => {
      const document = readFileSync(new URL(`../${path}`, import.meta.url), "utf8")
      assert.deepEqual(
        repeatedRowsIn(document, repeating),
        [],
        "A merge can have kept both versions of a row. Write one that says what both say.",
      )
    })
  }

  const keys = ["## Keys", "", "| Context | Keys |", "| --- | --- |", "| Grid | `i` |"]

  test("a row that is there in two versions is found", () => {
    const document = [...keys, "| Lists | `j` |", "| Grid | `i` or `Enter` |"]
    assert.deepEqual(repeatedRowsIn(document.join("\n"), new Map()), [
      '7: "## Keys › Context" has "Grid" already, at line 5',
    ])
  })

  test("a table with a reason to repeat a cell can do it", () => {
    const document = [...keys, "| Grid | `Enter` |"].join("\n")
    const allowed = new Map([["## Keys › Context", "each key has its row"]])
    assert.deepEqual(repeatedRowsIn(document, allowed), [])
  })

  test("two tables, empty cells and blocks of code can have the same cell", () => {
    const document = [
      ...[...keys, "| | `k` |", "| | `l` |", "", ...keys, ""],
      ...["```", "| Grid |", "| Grid |", "| Grid |", "```"],
    ]
    assert.deepEqual(repeatedRowsIn(document.join("\n"), new Map()), [])
  })

  test("a | inside a cell does not end it", () => {
    const document = ["| Line |", "| --- |", "| `5 \\| 6` |", "| `5 \\| 7` |"]
    assert.deepEqual(repeatedRowsIn(document.join("\n"), new Map()), [])
  })
})
