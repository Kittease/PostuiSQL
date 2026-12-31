// Prints what a recording showed at a mark: node record/peek.ts <app|shell> <mark> [seconds after]
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import xterm from "@xterm/headless"
import type { CastEvent } from "./terminal.ts"

const [name = "app", mark = "end", after = "0"] = process.argv.slice(2)
const file = fileURLToPath(new URL(`../out/${name}.cast`, import.meta.url))
const [header, ...lines] = readFileSync(file, "utf8").trim().split("\n")
const { width, height } = JSON.parse(header ?? "{}") as { width: number; height: number }
const events = lines.map((line) => JSON.parse(line) as CastEvent)
const at = events.find(([, kind, data]) => kind === "m" && data === mark)?.[0]
if (at === undefined) {
  throw new Error(`The recording has no mark "${mark}".`)
}
const terminal = new xterm.Terminal({ cols: width, rows: height, allowProposedApi: true })
for (const [seconds, kind, data] of events) {
  if (kind === "o" && seconds <= at + Number(after)) {
    await new Promise<void>((resolve) => terminal.write(data, resolve))
  }
}
for (let row = 0; row < height; row += 1) {
  console.log(terminal.buffer.active.getLine(row)?.translateToString(true) ?? "")
}
