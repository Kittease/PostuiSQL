// Running statements: one, a selection, the whole text, a question, an error, a cancellation, a
// transaction that is left open.
import { createFakeServices } from "../../../src/core/fakes/index.ts"
import { focusPanel, openObject } from "../../../src/ui/actions.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "2 statements in 0 ms. The last one: SELECT",
  "Run on shop-local?",
  "DELETE 7 · 0 ms",
  "Statement 2 of 6: relation",
  "Cancelled at statement 1 of 6.",
  "A transaction is open.",
]

const sql = [
  "select id from orders;",
  "select '🎉', id from ordrs;",
  "select 1;",
  "select 2;",
  "delete from orders;",
  "begin;",
].join("\n")

export async function run(): Promise<void> {
  const services = createFakeServices()
  services.shop.respond("delete from orders", { command: "DELETE 7" })
  const ui = openUiTest({ services })
  await ui.settle()
  ui.press("enter")
  await ui.settle()
  ui.update((state) => {
    openObject(state, { kind: "query", title: "scratch" }, sql)
    focusPanel(state, "sql")
  })
  const show = (step: string) => {
    const { cursor } = ui.app.state.editor.vim.buffer
    console.log(step, cursor.line, cursor.column, ui.screen())
  }
  for (const keys of ["enter", "3 G V j enter", "5 G enter", "n", "enter", "y"]) {
    ui.press(...keys.split(" "))
    await ui.settle()
    show(keys)
    ui.advance(5000)
  }
  for (const cancelled of [false, true]) {
    if (cancelled) {
      services.connections.current?.pause()
    }
    ui.press(":")
    ui.terminal.type("run")
    ui.press("enter")
    await ui.settle()
    ui.press("y")
    if (cancelled) {
      await new Promise<void>((resolve) => setTimeout(resolve, 10))
      ui.terminal.settle()
      show("running")
      ui.press("ctrl+c")
    }
    await ui.settle()
    show(":run")
    ui.advance(5000)
  }
  services.connections.current?.resume()
  ui.press("G", "enter")
  await ui.settle()
  ui.press("g", "1", "q")
  await ui.settle()
  show("q")
  console.log(services.connections.current?.statements.join(" | "))
}
