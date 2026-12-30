// Writes to a file the bytes that arrive from the terminal, for the test of the console of Windows:
// console-keys <file> [runtime]. With `runtime`, they are read by the runtime of scriptc alone,
// as before `src/ui/windows-console.ts`. The letter q ends it. A line comes every quarter of a second,
// so that a read that blocks shows.
import { appendFileSync } from "node:fs"
import "../helpers/whole-runtime.ts"
import { StandardInput, StandardOutput } from "../../src/ui/standard-streams.ts"
import { windowsConsole } from "../../src/ui/windows-console.ts"

const [, , file = "console-keys.log", reader] = process.argv
const console = reader === "runtime" ? null : windowsConsole()
const input = new StandardInput(() => false, console)
const output = new StandardOutput(console)
const note = (line: string) => appendFileSync(file, `${line}\n`)

const ticking = setInterval(() => note("tick"), 250)

input.on("data", (chunk) => {
  const bytes = Array.from(chunk, (byte) => byte.toString(16).padStart(2, "0"))
  note(`got ${bytes.join(" ")}`)
  if (chunk.includes(0x71)) {
    clearInterval(ticking)
    input.setRawMode(false)
    input.pause()
    output.off()
  }
})
output.on("resize", () => note(`size ${output.columns}x${output.rows}`))
// The clicks of the mouse, as the interface asks for them, and bracketed paste.
output.write("\x1b[?1000h\x1b[?1006h\x1b[?2004h")
input.setRawMode(true)
input.resume()
note(`ready ${console === null ? "runtime" : "console"} ${output.columns}x${output.rows}`)
