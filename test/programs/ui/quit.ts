// Leaving: the question about what is not saved, each of its answers, and `:q!`.
import { createFakeServices } from "../../../src/core/fakes/index.ts"
import { snippetSql } from "../../../src/core/index.ts"
import { openObject } from "../../../src/ui/actions.ts"
import { openUiTest, type UiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "1 snippet is not saved: pending-orders.",
  "Save the snippet and quit",
  "Save the snippet, then review the",
  "What you typed in scratch is not in a file",
  "Quitting rolls it back",
  "escape: stops 0, saved false",
  "g g enter: stops 1, saved true",
  "k enter: stops 1, saved false",
  ":q!: stops 1, saved false",
]

async function press(ui: UiTest, ...keys: string[]): Promise<void> {
  for (const key of keys) {
    ui.press(key)
    await ui.settle()
  }
}

async function command(ui: UiTest, line: string): Promise<void> {
  ui.press(":")
  ui.terminal.type(line)
  await press(ui, "enter")
}

/** The app with a snippet that is not saved. */
async function open(): Promise<UiTest> {
  const services = createFakeServices()
  const ui = openUiTest({ columns: 100, rows: 30, services })
  await ui.settle()
  for (const snippet of services.config.snippets.items) {
    const { scope, name } = snippet
    if (name === "pending-orders") {
      ui.update((state) => openObject(state, { kind: "snippet", scope, name }, snippetSql(snippet)))
    }
  }
  await press(ui, "g", "5", "i")
  ui.terminal.type("-- mine ")
  await press(ui, "escape")
  return ui
}

function report(ui: UiTest, answer: string): void {
  const { items } = ui.services.config.snippets
  const saved = items.some(({ text }) => text.includes("-- mine"))
  console.log(`${answer}: stops ${ui.stops()}, saved ${saved}`)
  console.log(ui.app.state.notifications.map(({ message }) => message).join("\n"))
}

export async function run(): Promise<void> {
  for (const keys of [["escape"], ["g", "g", "enter"], ["k", "enter"]]) {
    const ui = await open()
    await command(ui, "q")
    console.log(ui.screen())
    await press(ui, ...keys)
    report(ui, keys.join(" "))
  }

  const forced = await open()
  await command(forced, "q!")
  report(forced, ":q!")

  // Everything that can be lost, in one question.
  const ui = await open()
  await press(ui, "g", "1", "enter")
  await command(ui, "new")
  await press(ui, "i")
  ui.terminal.type("begin")
  await press(ui, "escape", "enter")
  ui.update(({ queue }) => queue.insert({ schema: "public", name: "orders" }))
  await press(ui, "g", "1", "q")
  console.log(ui.screen())
  await press(ui, "k", "enter")
  report(ui, "everything")
  console.log(ui.services.connections.current?.statements.join("\n"))
}
