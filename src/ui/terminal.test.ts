import assert from "node:assert/strict"
import { test } from "node:test"
import { type Frame, text } from "tui"
import { fakeTerminal } from "../../test/helpers/fake-terminal.ts"
import { openTerminal } from "./terminal.ts"

/** The sequences that take the whole screen and give it back. */
const enter = "\x1b[?1049h"
const leave = "\x1b[?1049l"

function open() {
  const terminal = fakeTerminal()
  const { input, output } = terminal
  let word = "first"
  const session = openTerminal({
    input,
    output,
    colors: "none",
    view: (frame: Frame) => {
      text(frame, 0, 0, word)
    },
  })
  return {
    terminal,
    session,
    say: (next: string) => {
      word = next
    },
  }
}

test("the terminal is given back while it is lent, then taken and drawn again", async () => {
  const { terminal, session, say } = open()
  assert.match(terminal.take(), /first/)
  assert.equal(terminal.raw(), true)

  await session.lend(async () => {
    const before = terminal.take()
    assert.ok(before.includes(leave))
    assert.equal(terminal.raw(), false)
    assert.equal(terminal.listeners.size, 0)
    say("second")
    session.redraw()
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(terminal.take(), "")
  })

  const after = terminal.take()
  assert.ok(after.includes(enter))
  assert.match(after, /second/)
  assert.equal(terminal.raw(), true)
  session.stop()
  await session.done()
  assert.ok(terminal.take().includes(leave))
  assert.equal(terminal.raw(), false)
})

test("lending again and again does not add listeners", async () => {
  const { terminal, session } = open()
  const { size } = terminal.listeners
  for (let time = 0; time < 12; time++) {
    await session.lend(async () => {})
  }
  assert.equal(terminal.listeners.size, size)
  session.stop()
  await session.done()
})

test("work that fails gives the interface back", async () => {
  const { terminal, session } = open()
  await assert.rejects(
    session.lend(async () => {
      terminal.take()
      throw new Error("no editor")
    }),
    { message: "no editor" },
  )
  assert.ok(terminal.take().includes(enter))
  session.stop()
  await session.done()
})

test("the interface does not come back when it is stopped while the terminal is lent", async () => {
  const { terminal, session } = open()
  await session.lend(async () => {
    session.stop()
    await session.done()
    terminal.take()
  })
  assert.equal(terminal.take(), "")
  await session.lend(async () => {})
  assert.equal(terminal.take(), "")
})
