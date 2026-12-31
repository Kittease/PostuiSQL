// The history: statements recorded on two profiles, a filter, a statement put back in the SQL panel,
// one copied, one deleted, the whole cleared, and a file that is damaged and too long.
import { createFakeServices } from "../../../src/core/fakes/index.ts"
import { focusPanel, openObject } from "../../../src/ui/actions.ts"
import { historyLimits, writeEntry } from "../../../src/ui/history/entries.ts"
import { historyPath } from "../../../src/ui/history/record.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "History of shop-local",
  'failed in 0 ms: relation "ordrs" does not exist',
  "No statement matches.",
  "files 1001 1",
  "5 SQL  test  test 2  scratch",
  "copied select id from orders",
  "deleted 1000 1",
  "Its 999 statements will be deleted",
  "cleared 1 1 0",
]

export async function run(): Promise<void> {
  const services = createFakeServices()
  const { files, clock } = services
  const at = clock.now() - 90_000_000
  const path = historyPath(services, { scope: "repo", name: "shop-local" })
  const old = Array.from({ length: historyLimits.statements + 20 }, (_, index) =>
    writeEntry({
      at: at + index,
      durationMs: 12_345,
      outcome: index % 2 === 0 ? "done" : "cancelled",
      detail: "SELECT",
      sql: `select '漢字 🎉',\n\t${index}`,
    }),
  )
  files.contents.set(path, `{"at":1}\nnot json\n${old.join("")}`)
  const ui = openUiTest({ services })
  await ui.settle()
  const press = async (...keys: string[]) => {
    ui.press(...keys)
    await ui.settle()
  }
  const command = async (line: string) => {
    ui.press(":")
    ui.terminal.type(line)
    await press("enter")
  }
  const runText = async (sql: string) => {
    ui.update((state) => {
      openObject(state, { kind: "query", title: "test" }, sql)
      focusPanel(state, "sql")
    })
    await command("run")
  }
  const show = (step: string) => {
    console.log(step, ui.screen(), JSON.stringify(ui.terminal.frame.cursor))
  }
  await press("g", "g", "j", "j", "enter")
  await runText("select 1; alter role ada password 'x'")
  ui.update((state) => focusPanel(state, "profiles"))
  await press("g", "g", "enter")
  await runText("select id from orders;\nselect * from ordrs")
  await command("history")
  show("open")
  await press("pagedown", "down", "up")
  show("moved")
  ui.terminal.type("ORD")
  show("nothing")
  ui.press("ctrl+u")
  ui.terminal.type("字 🎉', 77")
  show("filtered")
  await press("enter")
  show("loaded")
  const count = (step: string) => {
    const counts = [...files.contents.values()].map((text) => text.split("\n").length - 1)
    console.log(step, ...counts.sort((a, b) => b - a))
  }
  count("files")
  console.log([...files.contents.keys()].sort().join(" "))
  await command("history")
  await press("down", "ctrl+y")
  console.log("copied", services.clipboard.text)
  await press("ctrl+x")
  show("without one")
  count("deleted")
  await press("ctrl+l")
  show("asked")
  await press("escape")
  show("kept")
  await press("ctrl+l", "y")
  show("cleared")
  count("cleared")
}
