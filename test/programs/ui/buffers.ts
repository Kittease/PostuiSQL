// Several buffers: the strip, the keys and the list that go from one to another, a run that ends
// behind another buffer, closing one with a question, and leaving the connection.
import { parseSnippet } from "../../../src/config/snippets.ts"
import { createFakeServices } from "../../../src/core/fakes/index.ts"
import { focusPanel, openObject } from "../../../src/ui/actions.ts"
import { openSample } from "../../../src/ui/demo.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "5 SQL  orders  customers  pending-orders",
  "public.customers · SELECT * FROM public.customers;",
  "There is no buffer 9.",
  "A statement of this buffer is still running.",
  "Save them and close",
  "saved: select 1;",
  "left: scratch",
]

export async function run(): Promise<void> {
  const services = createFakeServices()
  const text = "select 1;\nselect 2;"
  const { snippets } = services.config
  snippets.items = [
    ...snippets.items.filter(({ name }) => name !== "pending-orders"),
    parseSnippet({ scope: "repo", name: "pending-orders" }, text),
  ]
  const ui = openUiTest({ services })
  await ui.settle()
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  const { state } = ui.app
  const show = (step: string) => {
    const { buffers, editor, grid, run: ran } = state
    const { cursor } = editor.vim.buffer
    const ids = (jumps: typeof buffers.back) => jumps.map(({ buffer }) => buffer).join()
    console.log(step, buffers.active, ids(buffers.back), ids(buffers.forward))
    console.log(cursor.line, cursor.column, grid?.row, state.tab, ran.results.length, ui.screen())
  }
  const command = async (line: string) => {
    ui.press(":")
    ui.terminal.type(line)
    ui.press("enter")
    await ui.settle()
  }

  ui.press("4", "j")
  ui.update((app) => {
    const relation = { schema: "public", name: "customers" }
    console.log(openObject(app, { kind: "table", relation }))
    const snippet = { kind: "snippet", scope: "repo", name: "pending-orders" } as const
    console.log(openObject(app, snippet, text))
    console.log(openObject(app, { kind: "table", relation: { schema: "public", name: "orders" } }))
    focusPanel(app, "sql")
  })
  for (const keys of ["g t", "2 g T", "3 g t", "ctrl+o", "g i", "9 g t", "2 ctrl+o", "ctrl+i"]) {
    ui.press(...keys.split(" "))
    show(keys)
  }
  await command("ls")
  show(":ls")
  ui.press("g", "g", "j", "enter")
  await ui.settle()
  show("picked")

  services.connections.current?.pause()
  ui.press("enter")
  await new Promise<void>((resolve) => setTimeout(resolve, 10))
  ui.press(":")
  ui.terminal.type("bd")
  ui.press("enter")
  console.log(state.notifications.map(({ message }) => message).join("\n"))
  ui.press("3", "g", "t")
  services.connections.current?.resume()
  await ui.settle()
  show("another one")
  ui.press("ctrl+o")
  show("the one that ran")

  ui.press("3", "g", "t", "G", "d", "d")
  await command("bd")
  show(":bd")
  ui.press("enter")
  await ui.settle()
  const saved = services.config.snippets.items.find(({ name }) => name === "pending-orders")
  console.log("saved:", saved?.text)
  await command("new")
  ui.press("i", "1", "escape", "g", "1", "x")
  await ui.settle()
  show("disconnected")
  const names = state.buffers.list.map(({ content }) => (content ?? state).open)
  console.log("left:", names.map((open) => (open?.kind === "query" ? open.title : "")).join())
}
