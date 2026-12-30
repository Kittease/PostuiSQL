// Records as the console of Windows gives them, for the tests that have no such console.

/** The parts of an `INPUT_RECORD` that count. By default, a character that has no key. */
export interface RecordParts {
  readonly unit: number
  readonly key?: number
  readonly down?: boolean
  readonly repeat?: number
  /** 1 is a key, 2 the mouse, 4 the size of the window, 16 its focus. */
  readonly type?: number
}

/** The 20 bytes of a record. */
export function consoleRecord(parts: RecordParts): Uint8Array {
  const { unit, key = 0, down = true, repeat = 1, type = 1 } = parts
  const view = new DataView(new ArrayBuffer(20))
  view.setUint16(0, type, true)
  view.setInt32(4, down ? 1 : 0, true)
  view.setUint16(8, repeat, true)
  view.setUint16(10, key, true)
  view.setUint16(14, unit, true)
  return new Uint8Array(view.buffer)
}

export function joinRecords(records: readonly Uint8Array[]): Uint8Array {
  return Uint8Array.from(records.flatMap((record) => Array.from(record)))
}
