import assert from "node:assert/strict"
import { test } from "node:test"
import { fakeConsole } from "../../test/helpers/fake-console.ts"
import { openWindowsConsole, windowsConsole } from "./windows-console.ts"

test("there is no console to open with Node, nor when a stream is not one", () => {
  assert.equal(windowsConsole(), null)
  assert.equal(openWindowsConsole(), null)
  const { calls, modes } = fakeConsole()
  modes.delete(7n)
  assert.equal(openWindowsConsole(calls), null)
})

test("the console is asked for sequences, and its output is put back as it was", () => {
  const { calls, inputMode, outputMode } = fakeConsole()
  const console = openWindowsConsole(calls)
  assert.ok(console)
  console.askForSequences()
  assert.equal(inputMode(), 0x3f7)
  console.prepareOutput()
  console.prepareOutput()
  assert.equal(outputMode(), 0x5)
  console.restoreOutput()
  assert.equal(outputMode(), 0x1)
})

test("everything that waits is read, in as many times as it takes", () => {
  const { calls, reads, type } = fakeConsole()
  const console = openWindowsConsole(calls)
  assert.ok(console)
  assert.equal(console.read(), "")
  const text = "é\x1b[A".repeat(50)
  type(text)
  assert.equal(console.read(), text)
  assert.deepEqual(reads, [128, 128, 128, 16])
  assert.equal(console.read(), "")
})
