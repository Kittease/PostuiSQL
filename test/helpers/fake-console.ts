// A console of Windows in memory.
import type { ConsoleCalls } from "../../src/ui/windows-console.ts"
import { consoleRecord } from "./console-records.ts"

const input = 3n
const output = 7n

/** What the program asks of a console, and what it is given. */
export function fakeConsole() {
  const modes = new Map([
    [input, 0x1f7],
    [output, 0x1],
  ])
  const records: Uint8Array[] = []
  const reads: number[] = []
  const put = (target: Uint8Array, value: number) =>
    new DataView(target.buffer, target.byteOffset, 4).setUint32(0, value, true)
  const calls: ConsoleCalls = {
    handle: (id) => (id === 0xfffffff6 ? input : output),
    mode: (handle, mode) => {
      const value = modes.get(handle)
      if (value === undefined) {
        return 0
      }
      put(mode, value)
      return 1
    },
    setMode: (handle, mode) => {
      modes.set(handle, mode)
      return 1
    },
    waiting: (_handle, count) => {
      put(count, records.length)
      return 1
    },
    read: (_handle, target, count) => {
      // The length of the view is a number of records: the memory of each goes on after it.
      const taken = records.splice(0, target.length)
      const memory = new Uint8Array(target.buffer, target.byteOffset, taken.length * 20)
      for (const [index, record] of taken.entries()) {
        memory.set(record, index * 20)
      }
      reads.push(taken.length)
      put(count, taken.length)
      return 1
    },
  }
  return {
    calls,
    modes,
    /** How many records each read gave. */
    reads,
    inputMode: () => modes.get(input),
    outputMode: () => modes.get(output),
    /** Presses the keys of a text: each goes down, then up. */
    type: (text: string) => {
      for (let index = 0; index < text.length; index++) {
        const unit = text.charCodeAt(index)
        records.push(consoleRecord({ unit }), consoleRecord({ unit, down: false }))
      }
    },
  }
}
