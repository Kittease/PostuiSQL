import assert from "node:assert/strict"
import { test } from "node:test"
import { type Frame, text } from "tui"
import { openTerminal } from "./terminal.ts"

/** The sequences that take the whole screen and give it back. */
const enter = "\x1b[?1049h"
const leave = "\x1b[?1049l"

/** A terminal in memory that counts the listeners it has. */
function fakeTerminal() {
  let written = ""
  let raw = false
  const listeners = new Set<unknown>()
  const input = {
    isTTY: true,
    setRawMode: (on: boolean) => {
      raw = on
    },
    on: (_event: "data", listener: (chunk: Uint8Array) => void) => listeners.add(listener),
    off: (_event: "data", listener: (chunk: Uint8Array) => void) => listeners.delete(listener),
    resume: () => {},
    pause: () => {},
  }
  const output = {
    isTTY: true,
    columns: 20,
    rows: 3,
    write: (bytes: Uint8Array | string) => {
      written += typeof bytes === "string" ? bytes : new TextDecoder().decode(bytes)
    },
    on: (_event: "resize", listener: () => void) => listeners.add(listener),
    off: (_event: "resize", listener: () => void) => listeners.delete(listener),
  }
  return {
    input,
    output,
    listeners,
    raw: () => raw,
    /** What was written since the last call. */
    take: () => {
      const taken = written
      written = ""
      return taken
    },
  }
}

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
