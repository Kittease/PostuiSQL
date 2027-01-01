import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createFakeServices } from "../../core/fakes/index.ts"
import type { Position, Range, TextBuffer } from "./buffer.ts"
import { at, editorAt, esc, press, unhandledText } from "./testing.ts"

const enter = "\r"

/** Where the cursor starts in the text and ends in the result is marked with `|`. */
type Case = [keys: string, text: string, result: string, register: string, why: string]

function marked(text: string): { text: string; cursor: Position } {
  const before = text.slice(0, text.indexOf("|")).split("\n")
  const cursor = at(before.length - 1, before.at(-1)?.length ?? 0)
  return { text: text.replace("|", ""), cursor }
}

/**
 * Presses keys and checks the text, the cursor and the register, where whole lines end with a
 * line break. The results are those of vim 9.1 with its default options, except for a yank that
 * covers nothing: it empties vim's register and leaves this one.
 */
function operatorTests(cases: readonly Case[]): void {
  for (const [keys, before, after, register, why] of cases) {
    test(`${JSON.stringify(keys)} on ${JSON.stringify(before)}: ${why}`, () => {
      const start = marked(before)
      const vim = editorAt(start.text, start.cursor)
      press(vim, keys)
      const expected = marked(after)
      assert.equal(vim.buffer.text, expected.text)
      assert.deepEqual(vim.buffer.cursor, expected.cursor)
      assert.equal(vim.register.plainText, register)
      assert.equal(vim.mode, "normal")
      assert.equal(vim.pending, "")
      assert.equal(vim.buffer.selection, undefined)
    })
  }
}

describe("d with a motion", () => {
  operatorTests([
    ["dw", "one |two three", "one |three", "two ", "the word and the blanks after it"],
    ["d2w", "|one two three", "|three", "one two ", "as many words as the count"],
    ["2dw", "|one two three", "|three", "one two ", "the count may come first"],
    ["2d2w", "|a b c d e", "|e", "a b c d ", "the counts multiply"],
    ["dw", "a |foo\n  bar", "a| \n  bar", "foo", "the last word leaves the line break"],
    ["dw", "a |foo  \nbar", "a| \nbar", "foo  ", "and takes the blanks at the end"],
    ["d2w", "a |foo\n  bar x", "a |x", "foo\n  bar ", "a count crosses lines"],
    ["d2w", "|foo\nbar\nx", "|x", "foo\nbar\n", "whole lines go away with their break"],
    ["dw", "|\nbar", "|bar", "\n", "an empty line is a word"],
    ["dw", "ab|c", "a|b", "c", "the last character of the text"],
    ["db", "one two| x", "one | x", "two", "back to the start of the word"],
    ["db", "|one", "|one", "", "nothing before the start of the text"],
    ["de", "|one two", "| two", "one", "the end of the word is included"],
    ["d2e", "|abc\nde  ", "|", "abc\nde  \n", "only blanks left: whole lines"],
    ["dh", "ab|c", "a|c", "b", "the character before"],
    ["3dl", "a|bcdef", "a|ef", "bcd", "characters after"],
    ["9dl", "a|bc\nd", "|a\nd", "bc", "not past the line"],
    ["d0", "  ab|c", "|c", "  ab", "to the start of the line"],
    ["d^", "  ab|c", "  |c", "ab", "to the first character of the line"],
    ["d$", "a|bc\nd", "|a\nd", "bc", "to the end of the line, without its break"],
    ["d2$", "a|bc\nde\nf", "|a\nf", "bc\nde", "to the end of a line below"],
    ["dj", "a\nb|b\n  c\nd", "a\n|d", "bb\n  c\n", "the lines of both ends"],
    ["dk", "a\nbb\nc|c\n  d", "a\n  |d", "bb\ncc\n", "upwards"],
    ["d9j", "a\n|b\nc", "|a", "b\nc\n", "as far as there are lines"],
    ["dj", "a\n|b", "a\n|b", "", "nothing without a line below"],
    ["dG", "a\n  b|b\nc", "|a", "  bb\nc\n", "to the last line"],
    ["d2G", "a\nb\nc|c\nd", "a\n|d", "b\ncc\n", "to the line of the count"],
    ["dgg", "a\nb|b\n  c", "  |c", "a\nbb\n", "to the first line"],
    ["dG", "|a\nb", "|", "a\nb\n", "the whole text leaves one empty line"],
    ["d}", "|a\nb\n\nc", "|\nc", "a\nb\n", "a block of lines, from its start"],
    ["d}", "a|a\nb\n\nc", "|a\n\nc", "a\nb", "a block of lines, from inside a line"],
    ["d}", "x\na |b\n", "x\na| \n", "b", "an empty last line stays"],
    ["d{", "\na\nb|c", "|c", "\na\nb", "back to the empty line"],
    ["d9}", "|a\nb", "|a\nb", "", "nothing when there are not that many blocks"],
    ["d\x1b[B", "a\n|b\nc\nd", "a\n|d", "b\nc\n", "arrows are motions too"],
    ["dl", "a|漢👩‍💻", "a|👩‍💻", "漢", "wide and joined characters are one"],
  ])
})

describe("c with a motion", () => {
  operatorTests([
    [`cwX${esc}`, "one |two three", "one |X three", "two", "cw leaves the blanks after the word"],
    [`cwX${esc}`, "on|e two", "on|X two", "e", "cw on the last character of a word"],
    [`c2wX${esc}`, "|one two three", "|X three", "one two", "with a count"],
    [`cwX${esc}`, "one|   two", "one|Xtwo", "   ", "cw on blanks takes them all"],
    [`cwX${esc}`, "|", "|X", "", "cw in an empty text"],
    [`c$XY${esc}`, "a|bc\nd", "aX|Y\nd", "bc", "to the end of the line"],
    [`cbX${esc}`, "one two| x", "one |X x", "two", "backwards"],
    [`chX${esc}`, "|abc", "|Xabc", "", "covering nothing still inserts"],
    [`cjX${esc}`, "a\n|b\nc\nd", "a\n|X\nd", "b\nc\n", "whole lines leave one to type in"],
    [`cGX${esc}`, "|a\nb", "|X", "a\nb\n", "the whole text"],
  ])

  test("the deletion and the typed text are one undo step", () => {
    const vim = editorAt("one two three", at(0, 4))
    press(vim, `cwXY${esc}`)
    assert.equal(vim.buffer.text, "one XY three")
    assert.equal(vim.buffer.undo(), true)
    assert.equal(vim.buffer.text, "one two three")
    assert.deepEqual(vim.buffer.cursor, at(0, 4))
    assert.equal(vim.buffer.undo(), false)
  })

  test("it goes to insert mode", () => {
    const vim = editorAt("one two")
    press(vim, "cw")
    assert.equal(vim.mode, "insert")
    assert.deepEqual(vim.buffer.cursor, at(0, 0))
  })

  test("a motion that is not possible does not insert", () => {
    const vim = editorAt("one")
    press(vim, "cj")
    assert.equal(vim.mode, "normal")
  })
})

describe("y with a motion", () => {
  operatorTests([
    ["yw", "one |two three", "one |two three", "two ", "the cursor stays"],
    ["yb", "one two| x", "one |two x", "two", "or goes to the start of the text"],
    ["y2w", "|a\nb\nc", "|a\nb\nc", "a\nb", "lines covered by a word motion stay text"],
    ["yj", "a|b\nc", "a|b\nc", "ab\nc\n", "lines downwards"],
    ["yk", "ab\nc|d", "a|b\ncd", "ab\ncd\n", "lines upwards, keeping the column"],
    ["ygg", "ab\nc|d", "|ab\ncd", "ab\ncd\n", "to the first line"],
    ["y$", "a|bc", "a|bc", "bc", "to the end of the line"],
    ["ywy0", "|one two", "|one two", "one ", "covering nothing keeps the register"],
  ])
})

describe("operators with f, F, t, T, ; and ,", () => {
  operatorTests([
    ["dfx", "a|bcxdx", "a|dx", "bcx", "f takes the character"],
    ["dtx", "a|bcxdx", "a|xdx", "bc", "t stops before it"],
    ["dFb", "abc|xd", "a|xd", "bc", "F takes it too, but not the one under the cursor"],
    ["dTb", "abcd|x", "ab|x", "cd", "T leaves it"],
    ["d2fx", "|axbxc", "|c", "axbx", "a count after the operator"],
    ["2d2fx", "|axbxcxdxe", "|e", "axbxcxdx", "the counts multiply"],
    [`ct)now${esc}`, "f(|a, b);", "f(no|w);", "a, b", "ct) replaces what is in the brackets"],
    ["yf)", "f|(a);", "f|(a);", "(a)", "y does not move"],
    ["fxd;", "|axbxc", "a|c", "xbx", "; takes the character it goes to"],
    ["fx;d,", "|axbxc", "a|xc", "xb", ", goes back up to the character"],
    ["dfz", "a|bc", "a|bc", "", "nothing when the character is missing"],
    ["cfzx", "a|bc", "a|c", "b", "c does not insert when it is missing: the x is a command"],
    ["dfd", "a|bdd", "a|d", "bd", "the character may be the key of the operator"],
    ["df2", "a|b2c", "a|c", "b2", "or a digit"],
  ])
})

describe("operators with /, n and N", () => {
  operatorTests([
    [`d/three${enter}`, "one |two three", "one |three", "two ", "up to the match"],
    [`d/x${enter}`, "a |b\nc x", "a |x", "b\nc ", "on another line"],
    [`d/c${enter}`, "a |b\nc", "a| \nc", "b", "a match that starts a line leaves the line break"],
    [`d/c${enter}`, "|a\nb\nc", "|c", "a\nb\n", "whole lines from the start of a line"],
    [`d2/x${enter}`, "|a x b x c", "|x c", "a x b ", "with a count"],
    [`c/ from${enter}*${esc}`, "select |a, b from t", "select |* from t", "a, b", "c inserts"],
    [`y/x${enter}`, "a |b x", "a |b x", "b ", "y stays at the start"],
    [`d/a${enter}`, "a b |c", "|c", "a b ", "a match before the cursor, around the end"],
    [`/x${enter}dn`, "|a x b x c", "a |x c", "x b ", "dn goes to the next match"],
    [`/x${enter}d2n`, "|a x b x c x d", "a |x d", "x b x c ", "with a count"],
    [`/x${enter}ndN`, "|a x b x c", "a |x c", "x b ", "dN goes back to the match before"],
    [`/x${enter}0d/${enter}`, "|a x", "|x", "a ", "an empty pattern is the last one"],
    [`d/dn${"\x7f"}${"\x7f"}b${enter}`, "|a b", "|b", "a ", "Backspace edits the pattern"],
  ])

  test("the operator is shown while the pattern is typed", () => {
    const vim = editorAt("a b")
    press(vim, "2d/b")
    assert.equal(vim.mode, "command")
    assert.equal(vim.pending, "2d/")
    assert.equal(vim.prompt, "b")
  })

  test("a search that finds nothing cancels the operator and says so", () => {
    for (const keys of [`d/z${enter}`, `c/z${enter}`, "dn", "cN"]) {
      const vim = editorAt("a b")
      const isNew = keys.includes("/")
      press(vim, keys)
      assert.equal(vim.buffer.text, "a b", keys)
      assert.equal(vim.mode, "normal")
      assert.match(vim.message ?? "", isNew ? /"z" was not found/ : /no search to repeat/)
      press(vim, "w")
      assert.deepEqual(vim.buffer.cursor, at(0, 2))
    }
  })
})

describe("dd, cc and yy", () => {
  operatorTests([
    ["dd", "a\nb|b\n  c", "a\n  |c", "bb\n", "the cursor goes after the indent"],
    ["dd", "a\n|b", "|a", "b\n", "the last line"],
    ["dd", "  |a", "|", "  a\n", "the only line"],
    ["3dd", "a\n|b\nc\nd\ne", "a\n|e", "b\nc\nd\n", "as many lines as the count"],
    ["d3d", "a\n|b\nc\nd\ne", "a\n|e", "b\nc\nd\n", "with the count in the middle"],
    ["2d2d", "|a\nb\nc\nd\ne", "|e", "a\nb\nc\nd\n", "the counts multiply"],
    ["9dd", "a\n|b\nc", "|a", "b\nc\n", "as far as there are lines"],
    ["2dd", "a\n|b", "a\n|b", "", "a count does nothing on the last line"],
    [`ccX${esc}`, "a\n  b|b\nc", "a\n|X\nc", "  bb\n", "the line stays, empty"],
    [`2ccX${esc}`, "|a\nb\nc", "|X\nc", "a\nb\n", "with a count, one line stays"],
    [`cc${esc}`, "a\nb|b", "a\n|", "bb\n", "without typed text"],
    ["yy", "a\nb|b\nc", "a\nb|b\nc", "bb\n", "the cursor stays"],
    ["2yy", "a|a\nb\nc", "a|a\nb\nc", "aa\nb\n", "with a count"],
    ["yydd", "|", "|", "\n", "an empty text"],
  ])
})

describe("x", () => {
  operatorTests([
    ["x", "a|bc", "a|c", "b", "the character under the cursor"],
    ["x", "ab|c", "a|b", "c", "the last one moves the cursor back"],
    ["3x", "a|bcdef", "a|ef", "bcd", "as many as the count"],
    ["9x", "a|bc\nd", "|a\nd", "bc", "not past the line"],
    ["x", "a\n|\nb", "a\n|\nb", "", "nothing on an empty line"],
  ])
})

describe("operators in visual mode", () => {
  operatorTests([
    ["vlld", "a|bcde", "a|e", "bcd", "the character under the cursor is included"],
    ["vhhd", "abc|de", "a|e", "bcd", "backwards"],
    ["vjd", "a|bc\ndef\ng", "a|f\ng", "bc\nde", "across lines"],
    ["v$d", "a|bc\nde", "a|de", "bc\n", "the line break after $"],
    ["vlx", "a|bcd", "a|d", "bc", "x deletes too"],
    ["vey", "one |two x", "one |two x", "two", "y puts the cursor at the start"],
    ["vbby", "one two |x", "|one two x", "one two x", "even when it was selected backwards"],
    [`vecX${esc}`, "one |two x", "one |X x", "two", "c deletes and inserts"],
    ["Vd", "a\nb|b\nc", "a\n|c", "bb\n", "one line"],
    ["Vjd", "a\n|b\nc\n  d", "a\n  |d", "b\nc\n", "lines"],
    ["Vkd", "a\nb\n|c", "|a", "b\nc\n", "lines upwards, to the end of the text"],
    ["Vjy", "a|b\ncd\ne", "|ab\ncd\ne", "ab\ncd\n", "y goes to the first line"],
    ["Vky", "ab\nc|d", "a|b\ncd", "ab\ncd\n", "and keeps the column upwards"],
    [`VjcX${esc}`, "a\n|b\nc\nd", "a\n|X\nd", "b\nc\n", "c leaves one line to type in"],
    ["VGd", "|a\nb", "|", "a\nb\n", "the whole text"],
  ])

  test("undo brings the cursor back to the start of the selection", () => {
    const vim = editorAt("a\nb\nc", at(0, 0))
    press(vim, "Vjd")
    vim.buffer.undo()
    assert.equal(vim.buffer.text, "a\nb\nc")
    assert.deepEqual(vim.buffer.cursor, at(0, 0))
  })
})

describe("p and P", () => {
  operatorTests([
    ["yyp", "a|b\nc", "ab\n|ab\nc", "ab\n", "lines go below"],
    ["yyP", "a\n  b|b", "a\n  |bb\n  bb", "  bb\n", "or above, after their indent"],
    ["yyp", "a\n|b", "a\nb\n|b", "b\n", "below the last line"],
    ["yy2p", "|a\nb", "a\n|a\na\nb", "a\n", "as many times as the count"],
    ["2yyjp", "|a\nb\nc", "a\nb\n|a\nb\nc", "a\nb\n", "several lines"],
    ["yyp", "|", "\n|", "\n", "an empty line"],
    ["ddp", "|a\nb", "b\n|a", "a\n", "what was deleted: swaps two lines"],
    ["ywP", "|one two", "one| one two", "one ", "characters go before the cursor"],
    ["yw$p", "|one two", "one twoone| ", "one ", "or after it, inside the line"],
    ["xp", "|abc", "b|ac", "a", "swaps two characters"],
    ["x3p", "|abc", "baa|ac", "a", "as many times as the count"],
    ["yljp", "|a\n\nb", "a\n|a\nb", "a", "into an empty line"],
    ["vjyP", "a|b\ncd\ne", "a|b\ncdb\ncd\ne", "b\ncd", "several lines of characters stay inline"],
    ["vjy2p", "ab|cd\nef", "abc|cd\nefcd\nefd\nef", "cd\nef", "the cursor goes to their start"],
    ["p", "a|b", "a|b", "", "nothing when the register is empty"],
    [`cwX${esc}p`, "|one two", "Xon|e two", "one", "what was replaced"],
  ])

  test("a put is one undo step", () => {
    const vim = editorAt("ab\nc", at(0, 1))
    press(vim, "yy3p")
    vim.buffer.undo()
    assert.equal(vim.buffer.text, "ab\nc")
    assert.deepEqual(vim.buffer.cursor, at(0, 1))
    assert.equal(vim.buffer.undo(), false)
  })

  test("a huge count does not exhaust the memory", () => {
    const vim = editorAt("abc")
    press(vim, "yl999999999p")
    assert.ok(vim.buffer.text.length > 1_000_000)
    assert.ok(vim.buffer.text.length < 20_000_000)
  })

  test("two editors with one register share what was yanked", () => {
    const first = editorAt("one\ntwo")
    const second = editorAt("three", at(0, 0), { register: first.register })
    press(first, "yy")
    press(second, "p")
    assert.equal(second.buffer.text, "three\none")
  })
})

describe("u and Ctrl+R", () => {
  const redo = "\x12"

  test("they walk the history across operators, puts and insertions", () => {
    const vim = editorAt("one two\nthree\nfour")
    const texts = [vim.buffer.text]
    for (const keys of ["dw", "jdd", "p", `cwfive${esc}`, "x", "Vkd"]) {
      press(vim, keys)
      assert.notEqual(vim.buffer.text, texts.at(-1), keys)
      texts.push(vim.buffer.text)
    }
    for (const text of texts.slice(0, -1).toReversed()) {
      press(vim, "u")
      assert.equal(vim.buffer.text, text)
    }
    press(vim, "u")
    assert.equal(vim.buffer.text, texts[0])
    for (const text of texts.slice(1)) {
      press(vim, redo)
      assert.equal(vim.buffer.text, text)
    }
    press(vim, redo)
    assert.equal(vim.buffer.text, texts.at(-1))
  })

  test("they take a count, and stop where the history does", () => {
    const vim = editorAt("abcdef")
    press(vim, "xxxx")
    press(vim, "3u")
    assert.equal(vim.buffer.text, "bcdef")
    press(vim, `2${redo}`)
    assert.equal(vim.buffer.text, "def")
    press(vim, "99u")
    assert.equal(vim.buffer.text, "abcdef")
    press(vim, `99${redo}`)
    assert.equal(vim.buffer.text, "ef")
  })

  test("the cursor goes back to where the operator started, and stays on a character", () => {
    const vim = editorAt("one two", at(0, 6))
    press(vim, "db")
    assert.deepEqual(vim.buffer.cursor, at(0, 4))
    press(vim, "$xu")
    assert.equal(vim.buffer.text, "one o")
    assert.deepEqual(vim.buffer.cursor, at(0, 4))
  })

  test("an operator that changes nothing adds no step", () => {
    const vim = editorAt("one")
    press(vim, "xyydhu")
    assert.equal(vim.buffer.text, "one")
  })

  test("an edit after an undo drops what was undone", () => {
    const vim = editorAt("abc")
    press(vim, `xu$x${redo}`)
    assert.equal(vim.buffer.text, "ab")
  })
})

describe("the clipboard of the system", () => {
  test("a yank writes to the clipboard service, whole lines with their line break", async () => {
    const { clipboard } = createFakeServices()
    const vim = editorAt("one two\nthree", at(0, 0), { clipboard })
    const copied: string[] = []
    for (const keys of ["yw", "yy", "yj", "vey", "Vy"]) {
      press(vim, keys)
      await Promise.resolve()
      copied.push(clipboard.text)
    }
    assert.deepEqual(copied, ["one ", "one two\n", "one two\nthree\n", "one", "one two\n"])
  })

  test("deletions, changes and empty yanks leave it alone", async () => {
    const { clipboard } = createFakeServices()
    clipboard.text = "from elsewhere"
    const vim = editorAt("one two three\nfour", at(0, 0), { clipboard })
    press(vim, `xdwcwX${esc}0y0Vd`)
    await Promise.resolve()
    assert.equal(clipboard.text, "from elsewhere")
  })

  test("a failed copy is reported, and the register has the text", async () => {
    const errors: unknown[] = []
    const failure = new Error("no clipboard")
    const vim = editorAt("one", at(0, 0), {
      clipboard: { write: () => Promise.reject(failure) },
      onClipboardError: (error) => errors.push(error),
    })
    press(vim, "yyp")
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(errors, [failure])
    assert.equal(vim.buffer.text, "one\none")
  })
})

describe("the = operator", () => {
  /** Stands for the formatter: writes the lines in capitals, with one more line before them. */
  function capitals(buffer: TextBuffer, lines: Range): void {
    buffer.replace(lines, `  --\n${buffer.textIn(lines).toUpperCase()}`)
  }

  const cases: [keys: string, cursor: Position, text: string, to: Position, why: string][] = [
    ["==", at(1, 1), "one\n  --\nTWO\nthree", at(1, 2), "the line"],
    ["=j", at(1, 1), "one\n  --\nTWO\nTHREE", at(1, 2), "the lines of a motion"],
    ["=w", at(0, 0), "  --\nONE\ntwo\nthree", at(0, 2), "whole lines for any motion"],
    ["gg=G", at(1, 1), "  --\nONE\nTWO\nTHREE", at(0, 2), "the whole text"],
    ["vl=", at(1, 0), "one\n  --\nTWO\nthree", at(1, 2), "whole lines for selected characters"],
    ["v$=", at(1, 0), "one\n  --\nTWO\nthree", at(1, 2), "not the line after a line break"],
    ["Vk=", at(1, 0), "  --\nONE\nTWO\nthree", at(0, 2), "selected lines"],
  ]
  for (const [keys, cursor, text, to, why] of cases) {
    test(`${keys} gives the hook ${why}, in one undo step`, () => {
      const vim = editorAt("one\ntwo\nthree", cursor, { format: capitals })
      press(vim, keys)
      assert.equal(vim.buffer.text, text)
      assert.deepEqual(vim.buffer.cursor, to)
      assert.equal(vim.mode, "normal")
      assert.equal(vim.register.mode, undefined)
      press(vim, "u")
      assert.equal(vim.buffer.text, "one\ntwo\nthree")
      assert.equal(vim.buffer.undo(), false)
    })
  }

  test("without a hook it takes its motion and changes nothing", () => {
    const vim = editorAt("one\ntwo", at(0, 1))
    assert.deepEqual(unhandledText(press(vim, "=G==")), [])
    assert.equal(vim.buffer.text, "one\ntwo")
    assert.deepEqual(vim.buffer.cursor, at(0, 1))
  })
})

describe("an operator that waits for its motion", () => {
  test("is shown with its counts", () => {
    const vim = editorAt("one\ntwo\nthree")
    const shown = [..."2d3gg"].map((key) => {
      press(vim, key)
      return vim.pending
    })
    assert.deepEqual(shown, ["2", "2d", "2d3", "2d3g", ""])
  })

  test("is cancelled by Escape", () => {
    const vim = editorAt("one two")
    assert.deepEqual(
      press(vim, `2d3${esc}w`).map((result) => result.type),
      ["pending", "pending", "pending", "handled", "handled"],
    )
    assert.equal(vim.buffer.text, "one two")
    assert.deepEqual(vim.buffer.cursor, at(0, 4))
  })

  test("is dropped when its find or its search is cancelled", () => {
    const backspace = "\x7f"
    const cancelled = [`df${esc}`, `dt${enter}`, `d/${esc}`, `d/a${esc}`, `d/${backspace}`]
    for (const keys of cancelled) {
      const vim = editorAt("one two a")
      assert.deepEqual(unhandledText(press(vim, keys)), [], JSON.stringify(keys))
      assert.equal(vim.mode, "normal")
      assert.equal(vim.pending, "")
      press(vim, "w")
      assert.equal(vim.buffer.text, "one two a")
      assert.deepEqual(vim.buffer.cursor, at(0, 4))
    }
  })

  test("waits on while a key that types nothing leaves the pattern open", () => {
    const vim = editorAt("one two")
    assert.deepEqual(unhandledText(press(vim, "d/\ttwo")), ["tab"])
    press(vim, enter)
    assert.equal(vim.buffer.text, "two")
  })

  test("is cancelled by any other key, which does nothing else", () => {
    // Given to the keymap, the q of dq would quit the app and Enter would run the statement.
    for (const keys of ["dq", "dix", "dy", "dgt", "d\r", "dp", "dv", "d2x"]) {
      const vim = editorAt("one two")
      assert.deepEqual(unhandledText(press(vim, keys)), [], keys)
      assert.equal(vim.buffer.text, "one two")
      assert.equal(vim.mode, "normal")
      assert.equal(vim.pending, "")
      press(vim, "w")
      assert.deepEqual(vim.buffer.cursor, at(0, 4))
    }
  })
})
