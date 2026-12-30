import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { timeLimit } from "../../../test/helpers/speed.ts"
import { type Position, TextBuffer } from "./buffer.ts"

function at(line: number, column: number): Position {
  return { line, column }
}

function bufferAt(text: string, cursor: Position): TextBuffer {
  const buffer = new TextBuffer(text)
  buffer.moveTo(cursor)
  return buffer
}

/** Types like insert mode does: one character at a time, at the cursor. */
function type(buffer: TextBuffer, text: string): void {
  for (const character of text) {
    buffer.insert(buffer.cursor, character)
  }
}

describe("text and cursor", () => {
  test("an empty buffer has one empty line", () => {
    const buffer = new TextBuffer()
    assert.deepEqual(buffer.lines, [""])
    assert.equal(buffer.text, "")
    assert.deepEqual(buffer.cursor, at(0, 0))
    assert.deepEqual(buffer.end, at(0, 0))
  })

  test("every kind of line break becomes \\n", () => {
    const buffer = new TextBuffer("a\r\nb\rc\n")
    assert.deepEqual(buffer.lines, ["a", "b", "c", ""])
    buffer.insert(at(3, 0), "d\r\ne\rf")
    assert.equal(buffer.text, "a\nb\nc\nd\ne\nf")
    assert.deepEqual(buffer.cursor, at(5, 1))
  })

  test("columns count characters, not code units or cells", () => {
    const buffer = new TextBuffer("漢字\nae\u0301👩‍💻")
    assert.equal(buffer.lineLength(0), 2)
    assert.equal(buffer.lineLength(1), 3)
    assert.equal(buffer.lineLength(2), 0)
    assert.deepEqual(buffer.end, at(1, 3))
  })

  test("the cursor stays inside the text", () => {
    const buffer = new TextBuffer("漢字\nabc")
    const moves: [Position, Position][] = [
      [at(0, 9), at(0, 2)],
      [at(1, -1), at(1, 0)],
      [at(-1, 2), at(0, 0)],
      [at(9, 0), at(1, 3)],
      [at(1, 3), at(1, 3)],
    ]
    for (const [wanted, reached] of moves) {
      buffer.moveTo(wanted)
      assert.deepEqual(buffer.cursor, reached)
    }
  })
})

describe("editing", () => {
  test("insert puts text between wide characters and the cursor after it", () => {
    const buffer = new TextBuffer("漢字")
    buffer.insert(at(0, 1), "é👩‍💻")
    assert.equal(buffer.text, "漢é👩‍💻字")
    assert.deepEqual(buffer.cursor, at(0, 3))
  })

  test("insert splits a line at a line break", () => {
    const buffer = new TextBuffer("漢字\nend")
    buffer.insert(at(0, 1), "a\n🇫🇷b\n")
    assert.deepEqual(buffer.lines, ["漢a", "🇫🇷b", "字", "end"])
    assert.deepEqual(buffer.cursor, at(2, 0))
  })

  test("delete removes whole characters and returns them", () => {
    const buffer = new TextBuffer("ae\u0301👩‍💻漢z")
    assert.equal(buffer.delete({ start: at(0, 1), end: at(0, 3) }), "e\u0301👩‍💻")
    assert.equal(buffer.text, "a漢z")
    assert.deepEqual(buffer.cursor, at(0, 1))
  })

  test("delete across lines joins them", () => {
    const buffer = new TextBuffer("漢字\nmiddle\n🇫🇷é!")
    assert.equal(buffer.delete({ start: at(0, 1), end: at(2, 1) }), "字\nmiddle\n🇫🇷")
    assert.deepEqual(buffer.lines, ["漢é!"])
    assert.deepEqual(buffer.cursor, at(0, 1))
  })

  test("replace swaps a range for text of another shape", () => {
    const buffer = new TextBuffer("SELECT 漢字\nFROM t")
    assert.equal(buffer.replace({ start: at(0, 7), end: at(1, 4) }, "é,\n👩‍💻"), "漢字\nFROM")
    assert.equal(buffer.text, "SELECT é,\n👩‍💻 t")
    assert.deepEqual(buffer.cursor, at(1, 1))
  })

  test("a range may be given backwards or reach past the text", () => {
    const buffer = new TextBuffer("漢字\nabc")
    assert.equal(buffer.textIn({ start: at(1, 1), end: at(0, 1) }), "字\na")
    assert.equal(buffer.textIn({ start: at(0, 0), end: at(9, 9) }), "漢字\nabc")
    assert.equal(buffer.delete({ start: at(1, 1), end: at(0, 1) }), "字\na")
    assert.equal(buffer.text, "漢bc")
  })

  test("a combining mark joins the character before it, and undo takes only the mark back", () => {
    const buffer = bufferAt("ex", at(0, 1))
    buffer.insert(buffer.cursor, "\u0301")
    assert.equal(buffer.text, "e\u0301x")
    assert.equal(buffer.lineLength(0), 2)
    assert.deepEqual(buffer.cursor, at(0, 1))
    buffer.undo()
    assert.equal(buffer.text, "ex")
    buffer.redo()
    assert.equal(buffer.text, "e\u0301x")
  })

  test("the lines read before an edit do not change", () => {
    const buffer = new TextBuffer("a\nb")
    const before = buffer.lines
    buffer.insert(at(0, 0), "x")
    assert.deepEqual(before, ["a", "b"])
    assert.notEqual(buffer.lines, before)
  })

  test("a paste of 200,000 lines arrives whole", () => {
    const buffer = new TextBuffer("[]")
    const pasted = "漢\n".repeat(200_000)
    buffer.insert(at(0, 1), pasted)
    assert.equal(buffer.text, `[${pasted}]`)
    assert.deepEqual(buffer.cursor, at(200_000, 0))
  })
})

describe("selection", () => {
  function selected(buffer: TextBuffer): string | undefined {
    return buffer.selection && buffer.textIn(buffer.selection)
  }

  test("characters: both ends are included, in either direction", () => {
    const buffer = bufferAt("a漢👩‍💻z", at(0, 1))
    assert.equal(buffer.selection, undefined)
    buffer.select("character")
    assert.equal(selected(buffer), "漢")
    buffer.moveTo(at(0, 2))
    assert.deepEqual(buffer.selection, { mode: "character", start: at(0, 1), end: at(0, 3) })
    assert.equal(selected(buffer), "漢👩‍💻")
    buffer.moveTo(at(0, 0))
    assert.equal(selected(buffer), "a漢")
  })

  test("characters: past the end of a line is its line break", () => {
    const buffer = bufferAt("ab\n\ncd", at(0, 1))
    buffer.select("character")
    buffer.moveTo(at(1, 0))
    assert.equal(selected(buffer), "b\n\n")
    buffer.moveTo(at(2, 2))
    assert.equal(selected(buffer), "b\n\ncd")
  })

  test("lines: whole lines, without the last line break", () => {
    const buffer = bufferAt("one\n漢字\nthree", at(1, 1))
    buffer.select("line")
    assert.deepEqual(buffer.selection, { mode: "line", start: at(1, 0), end: at(1, 2) })
    buffer.moveTo(at(0, 2))
    assert.equal(selected(buffer), "one\n漢字")
  })

  test("changing the mode keeps the start", () => {
    const buffer = bufferAt("one\ntwo", at(0, 1))
    buffer.select("character")
    buffer.moveTo(at(1, 0))
    buffer.select("line")
    assert.equal(selected(buffer), "one\ntwo")
    buffer.select("character")
    assert.equal(selected(buffer), "ne\nt")
  })

  test("clearing, editing, undo and redo drop it", () => {
    const buffer = new TextBuffer("abc")
    const actions = [
      () => buffer.clearSelection(),
      () => buffer.insert(at(0, 0), "x"),
      () => buffer.undo(),
      () => buffer.redo(),
    ]
    for (const action of actions) {
      buffer.select("character")
      assert.notEqual(buffer.selection, undefined)
      action()
      assert.equal(buffer.selection, undefined)
    }
  })
})

describe("undo and redo", () => {
  test("without steps they do nothing and say so", () => {
    const buffer = bufferAt("abc", at(0, 2))
    assert.equal(buffer.undo(), false)
    assert.equal(buffer.redo(), false)
    assert.equal(buffer.text, "abc")
    assert.deepEqual(buffer.cursor, at(0, 2))
  })

  test("each edit outside a group is a step", () => {
    const buffer = bufferAt("漢字", at(0, 2))
    buffer.insert(at(0, 0), "a")
    buffer.delete({ start: at(0, 1), end: at(0, 2) })
    assert.equal(buffer.text, "a字")
    buffer.undo()
    assert.equal(buffer.text, "a漢字")
    assert.deepEqual(buffer.cursor, at(0, 1))
    buffer.undo()
    assert.equal(buffer.text, "漢字")
    assert.deepEqual(buffer.cursor, at(0, 2))
    assert.equal(buffer.undo(), false)
  })

  test("a grouped insert is undone and redone in one step, with the cursor", () => {
    const buffer = bufferAt("SELECT 漢;", at(0, 3))
    buffer.beginGroup()
    buffer.moveTo(at(0, 8))
    type(buffer, ", é\nFROM 字")
    buffer.moveTo(at(1, 5))
    buffer.endGroup()
    const typed = "SELECT 漢, é\nFROM 字;"
    assert.equal(buffer.text, typed)

    assert.equal(buffer.undo(), true)
    assert.equal(buffer.text, "SELECT 漢;")
    assert.deepEqual(buffer.cursor, at(0, 3))

    assert.equal(buffer.redo(), true)
    assert.equal(buffer.text, typed)
    assert.deepEqual(buffer.cursor, at(1, 5))
    assert.equal(buffer.redo(), false)

    buffer.undo()
    assert.equal(buffer.text, "SELECT 漢;")
    assert.equal(buffer.undo(), false)
  })

  test("a group may hold edits of every kind, in several places", () => {
    const original = "one\n漢字\nthree"
    const buffer = new TextBuffer(original)
    buffer.beginGroup()
    type(buffer, "ab")
    buffer.delete({ start: at(0, 1), end: at(0, 2) })
    type(buffer, "👩‍💻")
    buffer.replace({ start: at(1, 1), end: at(2, 2) }, "x\ny\nz")
    buffer.delete({ start: at(0, 2), end: at(1, 1) })
    type(buffer, "!")
    buffer.endGroup()
    const edited = buffer.text
    assert.equal(edited, "a👩‍💻!x\ny\nzree")
    buffer.undo()
    assert.equal(buffer.text, original)
    buffer.redo()
    assert.equal(buffer.text, edited)
  })

  test("a group inside a group belongs to it", () => {
    const buffer = new TextBuffer()
    buffer.beginGroup()
    type(buffer, "a")
    buffer.beginGroup()
    type(buffer, "b")
    buffer.endGroup()
    type(buffer, "c")
    buffer.endGroup()
    buffer.endGroup()
    buffer.undo()
    assert.equal(buffer.text, "")
    assert.equal(buffer.undo(), false)
  })

  test("undo in an open group ends it", () => {
    const buffer = new TextBuffer()
    buffer.beginGroup()
    buffer.beginGroup()
    type(buffer, "abc")
    assert.equal(buffer.undo(), true)
    assert.equal(buffer.text, "")
    type(buffer, "de")
    buffer.undo()
    assert.equal(buffer.text, "d")
  })

  test("a new edit after undo clears what could be redone", () => {
    const buffer = new TextBuffer("漢")
    buffer.insert(at(0, 1), "a")
    buffer.insert(at(0, 2), "b")
    buffer.undo()
    buffer.undo()
    buffer.insert(at(0, 1), "c")
    assert.equal(buffer.redo(), false)
    assert.equal(buffer.text, "漢c")
    buffer.undo()
    assert.equal(buffer.text, "漢")
  })

  test("an edit in a group clears it too", () => {
    const buffer = new TextBuffer()
    buffer.insert(at(0, 0), "a")
    buffer.undo()
    buffer.beginGroup()
    type(buffer, "b")
    buffer.endGroup()
    assert.equal(buffer.redo(), false)
  })

  test("what changes nothing is not a step and keeps redo", () => {
    const buffer = new TextBuffer("漢字")
    buffer.insert(at(0, 2), "a")
    buffer.undo()
    buffer.insert(at(0, 1), "")
    buffer.delete({ start: at(0, 1), end: at(0, 1) })
    buffer.replace({ start: at(0, 0), end: at(0, 2) }, "漢字")
    buffer.moveTo(at(0, 1))
    buffer.beginGroup()
    buffer.endGroup()
    assert.equal(buffer.undo(), false)
    assert.equal(buffer.redo(), true)
    assert.equal(buffer.text, "漢字a")
  })
})

describe("offsets", () => {
  const text = "a漢\n\ne\u0301👩‍💻z"

  test("offsetAt gives the index in the text", () => {
    const buffer = new TextBuffer(text)
    for (const [position, rest] of [
      [at(0, 0), text],
      [at(0, 1), "漢\n\ne\u0301👩‍💻z"],
      [at(0, 2), "\n\ne\u0301👩‍💻z"],
      [at(1, 0), "\ne\u0301👩‍💻z"],
      [at(2, 1), "👩‍💻z"],
      [at(2, 2), "z"],
      [at(9, 9), ""],
    ] as const) {
      assert.equal(text.slice(buffer.offsetAt(position)), rest)
      assert.deepEqual(buffer.positionAt(text.length - rest.length), buffer.clamp(position))
    }
  })

  test("positionAt gives the character around an offset inside it", () => {
    const buffer = new TextBuffer(text)
    assert.deepEqual(buffer.positionAt(text.indexOf("\u0301")), at(2, 0))
    assert.deepEqual(buffer.positionAt(text.indexOf("z") - 1), at(2, 1))
  })

  test("positionAt stays inside the text", () => {
    const buffer = new TextBuffer(text)
    assert.deepEqual(buffer.positionAt(-5), at(0, 0))
    assert.deepEqual(buffer.positionAt(999), at(2, 3))
  })
})

describe("on 10,000 lines", () => {
  const line = "  SELECT id, 'é漢👩‍💻' AS label FROM public.orders WHERE total > 100"
  const text = Array.from({ length: 10_000 }, () => line).join("\n")
  const middle = at(5_000, 12)

  /** `run` differs each time, so that an edit never finds its work already done. */
  type Operation = (buffer: TextBuffer, run: number) => void

  /** The median time of `operation`, so that a pause of the machine does not fail the test. */
  function median(buffer: TextBuffer, operation: Operation): number {
    const times = Array.from({ length: 31 }, (_, run) => {
      const start = performance.now()
      operation(buffer, run)
      return performance.now() - start
    })
    return times.sort((a, b) => a - b)[15] ?? Number.POSITIVE_INFINITY
  }

  const operations: Record<string, Operation> = {
    "typing a character": (buffer) => buffer.insert(middle, "é"),
    "starting a line": (buffer) => buffer.insert(middle, "\n"),
    "pasting 100 lines": (buffer) => buffer.insert(middle, `${line}\n`.repeat(100)),
    "deleting a character": (buffer) => buffer.delete({ start: at(1_000, 12), end: at(1_000, 13) }),
    "deleting 100 lines": (buffer) => buffer.delete({ start: middle, end: at(5_100, 0) }),
    "replacing a word": (buffer, run) =>
      buffer.replace({ start: at(1_000, 12), end: at(1_000, 20) }, `漢字${run}`),
    "moving the cursor": (buffer) => buffer.moveTo(at(9_999, 30)),
    "finding an offset": (buffer) => buffer.offsetAt(at(9_999, 30)),
    "finding a position": (buffer) => buffer.positionAt(text.length - 200),
    "reading the text": (buffer) => buffer.text,
    "undo and redo of a session of 2,000 characters": (buffer) => {
      buffer.undo()
      buffer.redo()
    },
  }
  for (const [name, operation] of Object.entries(operations)) {
    test(`${name} takes less than 5 ms`, (t) => {
      const buffer = bufferAt(text, middle)
      buffer.beginGroup()
      type(buffer, "word word\n".repeat(200))
      buffer.endGroup()
      const time = median(buffer, operation)
      t.diagnostic(`${time.toFixed(3)} ms`)
      assert.ok(time < timeLimit(5), `it took ${time.toFixed(3)} ms`)
    })
  }
})
