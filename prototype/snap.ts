// Prints text snapshots of the prototype: node snap.ts [columns] [rows] [keys...]
// Keys are shortcuts ("j", "enter", "ctrl+w") or text:<string> to type a string.
import { createTestApp } from "tui"
import { keys, view } from "./ui.ts"

const columns = Number(process.argv[2] ?? 140)
const rows = Number(process.argv[3] ?? 42)
const app = createTestApp({ columns, rows, view, keys, mouse: { motion: false } })
for (const step of process.argv.slice(4)) {
  if (step.startsWith("text:")) {
    app.type(step.slice(5))
  } else {
    app.press(step)
  }
}
console.log(app.screen().join("\n"))
