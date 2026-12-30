// A terminal in memory, to read what the app asks of a real one.

/** A terminal in memory that counts the listeners it has. */
export function fakeTerminal() {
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
