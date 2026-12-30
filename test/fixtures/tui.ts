// A minimal tui program. The smoke test builds it and compares it with Node, so that a change
// that stops tui from compiling to native code is noticed even when src/main.ts does not use it.
import { createTestApp, type Frame, Input, Listbox, runApp, text } from "tui"
import { text as ask } from "tui/prompt"

const items = ["orders", "customers", "événements 漢字"].map((value) => ({ value, label: value }))
let query = ""
let picked = "nothing"

function view(frame: Frame) {
  const { columns, rows } = frame.rect
  Input.Root(
    frame,
    {
      id: "search",
      label: "Search",
      value: query,
      onValueChange: (value) => {
        query = value
      },
    },
    (root) => Input.Field(root, { x: 0, y: 0, columns, rows: 1 }),
  )
  Listbox.Root(
    frame,
    {
      id: "tables",
      label: "Tables",
      items,
      onValueChange: (value) => {
        picked = value
      },
    },
    (root) => Listbox.Content(root, { x: 0, y: 1, columns, rows: rows - 2 }),
  )
  text(frame, 0, rows - 1, `Picked: ${picked}`)
}

const test = createTestApp({ columns: 30, rows: 5, view })
test.type("ab")
test.press("tab")
test.press("down")
test.press("enter")
console.log(test.screen().join("\n"))

console.log(`Answer: ${await ask({ message: "Profile name" })}`)

const app = runApp({ view, rows: 5 })
await app.settle()
app.stop()
await app.done()
console.log("Stopped")
