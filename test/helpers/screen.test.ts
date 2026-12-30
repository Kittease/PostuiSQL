import assert from "node:assert/strict"
import { test } from "node:test"
import { Screen } from "./screen.ts"

test("a screen places the text that sequences place, whatever the chunks", () => {
  const screen = new Screen(10, 3)
  for (const part of [
    "\x1b[?1049h\x1b[2J\x1b",
    "[2;3",
    "Hab\x1b[31mc\x1b[1Dé日",
    "\r\n\x1b]0;title\x07end",
  ]) {
    screen.write(part)
  }
  assert.equal(screen.text(), "\n  abé日\nend")
  assert.deepEqual([...screen.modes], [1049])
  assert.deepEqual([...screen.unknown], [])
})

test("a screen erases, wraps, scrolls and changes size", () => {
  const screen = new Screen(4, 2)
  screen.write("abcdef")
  assert.equal(screen.text(), "abcd\nef")
  screen.write("\r\ngh")
  assert.equal(screen.text(), "ef\ngh")
  screen.write("\x1b[1;1H\x1b[X\x1b[2;2H\x1b[K")
  assert.equal(screen.text(), " f\ng")
  screen.resize(2, 1)
  assert.equal(screen.text(), " f")
  screen.write("\x1b[2J")
  assert.equal(screen.text(), "")
})

test("a screen answers what a terminal is asked", () => {
  const answers: string[] = []
  const screen = new Screen(4, 2, (text) => answers.push(text))
  screen.write("a\x1b[6n\x1b[c")
  assert.equal(answers[0], "\x1b[1;2R")
  assert.ok(answers[1]?.startsWith("\x1b[?61;"))
})
