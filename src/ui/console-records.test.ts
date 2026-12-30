import assert from "node:assert/strict"
import { test } from "node:test"
import { consoleRecord, joinRecords } from "../../test/helpers/console-records.ts"
import { ConsoleRecords } from "./console-records.ts"

function textOf(...records: Uint8Array[]): string {
  return new ConsoleRecords().read(joinRecords(records), records.length)
}

test("the characters of the keys that go down are read, and the others are not", () => {
  assert.equal(
    textOf(
      consoleRecord({ unit: 0x6a, key: 0x4a }),
      consoleRecord({ unit: 0x6a, key: 0x4a, down: false }),
      // Shift alone has no character.
      consoleRecord({ unit: 0, key: 0x10 }),
      // The mouse, the size of the window and its focus are not keys.
      consoleRecord({ unit: 0x41, type: 2 }),
      consoleRecord({ unit: 0x41, type: 4 }),
      consoleRecord({ unit: 0x41, type: 16 }),
      consoleRecord({ unit: 0xe9 }),
    ),
    "jé",
  )
})

test("a sequence comes as one record for each character", () => {
  assert.equal(
    textOf(...Array.from("\x1b[A", (each) => consoleRecord({ unit: each.charCodeAt(0) }))),
    "\x1b[A",
  )
})

test("a key that is held is repeated", () => {
  assert.equal(textOf(consoleRecord({ unit: 0x6a, repeat: 3 })), "jjj")
})

test("Ctrl+Space is a zero, whether the console translates it or not", () => {
  assert.equal(textOf(consoleRecord({ unit: 0 })), "\0")
  assert.equal(textOf(consoleRecord({ unit: 0, key: 0x20 })), "\0")
  assert.equal(textOf(consoleRecord({ unit: 0, key: 0x32 })), "\0")
})

test("a character typed by its number comes when Alt goes up", () => {
  assert.equal(textOf(consoleRecord({ unit: 0x20ac, key: 0x12, down: false })), "€")
  assert.equal(textOf(consoleRecord({ unit: 0, key: 0x12, down: false })), "")
})

test("a character in two halves is read whole, even across two reads", () => {
  const [high, low] = [consoleRecord({ unit: 0xd83d }), consoleRecord({ unit: 0xde00 })]
  assert.equal(textOf(high, low), "😀")
  const records = new ConsoleRecords()
  assert.equal(records.read(joinRecords([consoleRecord({ unit: 0x61 }), high]), 2), "a")
  assert.equal(records.read(low, 1), "😀")
  assert.equal(records.read(low, 0), "")
})
