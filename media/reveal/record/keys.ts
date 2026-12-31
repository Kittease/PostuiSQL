// What is typed in the video, beat by beat. Change it here, then record again.
import type { Recording } from "./terminal.ts"

/** The bytes a terminal sends for the keys that have a name. */
const named: Record<string, string> = {
  Enter: "\r",
  Esc: "\x1b",
  Tab: "\t",
  Space: " ",
  "Ctrl+l": "\x0c",
  "Ctrl+o": "\x0f",
  "Ctrl+u": "\x15",
}

/** The palette of One Dark, token by token: the same names as in `[theme]` of config.toml. */
export const oneDark: Record<string, string> = {
  background: "#282c34",
  overlay: "#21252b",
  current_row: "#2c313c",
  selection: "#3e4451",
  cursor: "#61afef",
  on_cursor: "#21252b",
  text: "#abb2bf",
  muted: "#828997",
  faint: "#5c6370",
  border: "#4b5263",
  focus: "#61afef",
  on_accent: "#21252b",
  match: "#e5c07b",
  success: "#98c379",
  warning: "#e5c07b",
  error: "#e06c75",
  added: "#98c379",
  changed: "#e5c07b",
  removed: "#e06c75",
  "series.1": "#61afef",
  "series.2": "#e06c75",
  "series.3": "#98c379",
  "series.4": "#d19a66",
  "series.5": "#c678dd",
  "series.6": "#56b6c2",
  "syntax.keyword": "#c678dd",
  "syntax.string": "#98c379",
  "syntax.number": "#d19a66",
  "syntax.comment": "#5c6370",
  "syntax.function": "#61afef",
  "syntax.parameter": "#e06c75",
}

/** Types keys one after the other. Each is shown in the video, unless `quietly` is set. */
async function keys(app: Recording, list: string, each = 60, quietly = false): Promise<void> {
  for (const key of list.split(" ")) {
    app.type(named[key] ?? key, quietly ? undefined : key)
    await app.sleep(each)
  }
}

/** Types a text, a character at a time. The video shows it as one key. */
async function text(app: Recording, typed: string, each = 28, shown?: string): Promise<void> {
  let first = true
  for (const character of typed) {
    app.type(character, first ? shown : undefined)
    first = false
    await app.sleep(each)
  }
}

/** The whole visit of the interface. Each mark is a beat of `page/timeline.js`. */
export async function visit(app: Recording): Promise<void> {
  await app.see(/not connected/)
  await app.quiet(400)

  app.mark("connect")
  await app.sleep(400)
  await keys(app, "Enter")
  await app.see(/● shop /)
  await app.see(/▾ audit/)
  await app.quiet(500)

  app.mark("find")
  await keys(app, "g2", 150)
  await text(app, "/event", 55, "/event")
  await keys(app, "Enter", 160)
  await keys(app, "Enter")
  await app.see(/of 1000000/)
  await app.quiet(400)

  app.mark("scroll")
  await keys(app, "g6", 60, true)
  await app.sleep(200)
  app.type("j", "j")
  for (let row = 0; row < 90; row += 1) {
    app.type("j")
    await app.sleep(16)
  }
  await app.quiet(300)
  app.mark("last")
  await app.sleep(200)
  await keys(app, "G")
  await app.see(/row 1000000 of 1000000/)
  await app.quiet(500)
  app.mark("search")
  await text(app, "/paid", 55, "/paid")
  await keys(app, "Enter")
  await app.quiet(600)

  app.mark("orders")
  await keys(app, "Esc", 60, true)
  await keys(app, "g2", 60, true)
  await text(app, "/orders", 20)
  await keys(app, "Enter", 60, true)
  await keys(app, "Enter", 60, true)
  await app.see(/of 20000/)
  await keys(app, "g6", 60, true)
  await app.quiet(400)

  app.mark("sort")
  await app.sleep(200)
  await keys(app, "s", 250)
  await keys(app, "s")
  await app.see(/ORDER BY id DESC/)
  await app.quiet(400)
  app.mark("filter")
  await keys(app, "F", 200)
  await keys(app, "a", 200)
  await keys(app, "j j j", 70, true)
  await keys(app, "Enter", 200)
  await keys(app, "l l l l", 60, true)
  await keys(app, "Tab", 100, true)
  await text(app, "1000", 60, "> 1000")
  await app.sleep(150)
  await keys(app, "Enter", 260)
  await keys(app, "Enter")
  await app.see(/WHERE total > 1000/)
  await app.quiet(600)

  app.mark("edit")
  await app.sleep(100)
  await keys(app, "l l", 60, true)
  await keys(app, "i", 160)
  await keys(app, "Ctrl+u", 60, true)
  await text(app, "re", 110, "re")
  await app.see(/│ refunded │/)
  await app.sleep(350)
  await keys(app, "Enter")
  await app.quiet(400)
  app.mark("insert")
  await keys(app, "j", 60, true)
  await keys(app, "o", 200)
  await keys(app, "0 l i", 50, true)
  await text(app, "17", 50, "17")
  await keys(app, "Tab", 80)
  await text(app, "paid", 40, "paid")
  await keys(app, "Tab", 80)
  await text(app, "42.50", 40, "42.50")
  await keys(app, "Enter")
  await app.quiet(400)
  app.mark("delete")
  await keys(app, "j j j", 70, true)
  await keys(app, "dd")
  await app.see(/Changes \(3\)/)
  await app.quiet(500)

  app.mark("review")
  await keys(app, "g3", 200)
  await keys(app, "a")
  await app.see(/Review 3 changes/)
  await app.sleep(1100)
  app.mark("apply")
  await keys(app, "Enter")
  await app.see(/3 changes applied/)
  await app.quiet(700)

  app.mark("follow")
  await keys(app, "g6", 60, true)
  await keys(app, "g g 0 l", 50, true)
  await app.sleep(150)
  await keys(app, "gd")
  await app.see(/FROM public\.customers/)
  await app.quiet(700)
  app.mark("back")
  await keys(app, "Ctrl+o")
  await app.see(/ORDER BY id/)
  await app.quiet(500)

  app.mark("relations")
  await keys(app, "]", 50, true)
  await keys(app, "]", 50, true)
  await keys(app, "]", 50, true)
  await keys(app, "]", 50, true)
  await app.see(/depth 1/)
  await app.quiet(500)
  await keys(app, "]d", 60)
  await app.see(/depth 2/)
  await app.quiet(900)

  app.mark("write")
  await app.sleep(50)
  await text(app, ":new", 10)
  await keys(app, "Enter", 60, true)
  await app.quiet(200)
  await keys(app, "g5", 60, true)
  await app.quiet(300)
  app.mark("type")
  await keys(app, "i", 60)
  await text(
    app,
    "select c.country, sum(o.total) as revenue from orders o join customers c on c.id = o.cu",
    14,
  )
  await app.see(/customer_id/)
  await app.sleep(450)
  await keys(app, "Tab", 120)
  await text(app, " where o.total > 500 group by 1 order by 2 desc", 14)
  await keys(app, "Esc", 250)
  app.mark("format")
  await keys(app, "gg=G")
  await app.see(/ORDER BY 2 DESC/)
  await app.sleep(500)
  app.mark("run")
  await keys(app, "Enter")
  await app.see(/row 1 of 8/)
  await app.quiet(700)

  app.mark("export")
  await keys(app, "Esc", 100, true)
  await text(app, ":export csv revenue.csv", 12, ":export csv revenue.csv")
  await keys(app, "Enter")
  await app.see(/Exported 8 rows/)
  await app.quiet(900)

  app.mark("explain")
  await keys(app, "Esc", 100, true)
  await text(app, ":explain analyze", 14, ":explain analyze")
  await keys(app, "Enter")
  await app.see(/Hash Join/)
  await app.quiet(900)

  app.mark("chart")
  await keys(app, "g4", 60, true)
  await keys(app, "j j", 60, true)
  await app.quiet(150)
  await keys(app, "Enter")
  await app.see(/bar · 10 rows/)
  await app.quiet(900)

  app.mark("report")
  await text(app, ":report sales", 14, ":report sales")
  await keys(app, "Enter")
  await app.see(/5 blocks · refreshed/)
  await app.quiet(1100)

  // Every colour is a setting. They are typed one after the other: the video shows the result.
  app.mark("light")
  await app.sleep(300)
  app.mark("setting")
  for (const [token, color] of Object.entries(oneDark)) {
    app.type(`:set theme.${token} ${color}\r`)
    await app.sleep(25)
  }
  await app.see(/until you quit/)
  // From another panel, where Esc does not close the report.
  await keys(app, "g4", 100, true)
  // Each command left a message: Esc dismisses them one after the other.
  while (/until you quit/.test(app.screen())) {
    const before = app.screen()
    app.type("\x1b")
    while (app.screen() === before) {
      await app.sleep(5)
    }
  }
  await keys(app, "g6", 100, true)
  await app.quiet(300)
  app.mark("dark")
  await app.sleep(1500)

  app.mark("end")
}

/** The commands of the beat about agents, typed in a shell. */
export async function ask(shell: Recording): Promise<void> {
  await shell.see(/❯/)
  await shell.quiet(200)
  shell.mark("query")
  await shell.sleep(100)
  await text(
    shell,
    `postuisql query shop "SELECT id, total FROM orders" --limit 3 --format json`,
    9,
  )
  await shell.sleep(80)
  shell.type("\r")
  await shell.see(/3 rows/)
  await shell.quiet(300)
  shell.mark("refused")
  await text(shell, `postuisql query shop "DELETE FROM orders"`, 9)
  await shell.sleep(80)
  shell.type("\r")
  await shell.see(/Add --write/)
  await shell.quiet(1500)
  shell.mark("end")
}
