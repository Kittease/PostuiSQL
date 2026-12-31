// What is typed in the video, beat by beat. Change it here, then record again.
// The video plays the beats at the speed of the recording: the pauses here are those that are seen.
import type { Recording } from "./terminal.ts"

/** The bytes a terminal sends for the keys that have a name. */
const named: Record<string, string> = {
  Enter: "\r",
  Esc: "\x1b",
  "Ctrl+u": "\x15",
}

/** Types keys one after the other. Each is shown in the video, unless `quietly` is set. */
async function keys(app: Recording, list: string, each = 60, quietly = false): Promise<void> {
  for (const key of list.split(" ")) {
    app.type(named[key] ?? key, quietly ? undefined : key)
    await app.sleep(each)
  }
}

/** Types a text, a character at a time. The video shows it as one key. */
async function text(app: Recording, typed: string, each: number, shown?: string): Promise<void> {
  for (const [index, character] of [...typed].entries()) {
    app.type(character, index === 0 ? shown : undefined)
    await app.sleep(each)
  }
}

/** The whole visit. Each mark is a beat of `page/timeline.js`. */
export async function visit(app: Recording): Promise<void> {
  // Before the video: a table is open, filtered and sorted.
  await app.see(/not connected/)
  await app.quiet(400)
  await keys(app, "Enter", 60, true)
  await app.see(/▾ audit/)
  await app.quiet(500)
  await keys(app, "g2", 60, true)
  await text(app, "/orders", 20)
  await keys(app, "Enter Enter", 60, true)
  await app.see(/of 20000/)
  await text(app, ":where total > 1000", 10)
  await keys(app, "Enter", 60, true)
  await app.see(/WHERE total > 1000/)
  await keys(app, "g6", 60, true)
  await keys(app, "s s", 200, true)
  await app.see(/ORDER BY id DESC/)
  await keys(app, "Esc", 60, true)
  // The cell to edit is far from the edges, so that its suggestions have room.
  await keys(app, "j j j j j j j j j j l l", 50, true)
  await app.quiet(900)

  app.mark("start")
  await app.sleep(1200)

  app.mark("edit")
  await app.sleep(650)
  await keys(app, "i", 500)
  await keys(app, "Ctrl+u", 60, true)
  await text(app, "shi", 130, "shipped")
  await app.see(/│ shipped │/)
  await app.sleep(300)
  await keys(app, "Enter")
  await app.see(/Changes \(1\)/)
  await app.quiet(600)

  // The JSON of the next order. Two rows make two entries in the queue.
  app.mark("json")
  await keys(app, "j", 160, true)
  await keys(app, "l l l", 110, true)
  await app.sleep(350)
  await keys(app, "E")
  await app.see(/details · jsonb/)
  await app.sleep(550)
  await keys(app, "j $ b c w", 60, true)
  await text(app, "true", 75, "true")
  await app.sleep(250)
  await keys(app, "Esc j $ b c w", 50, true)
  await text(app, '"NEWYEAR27"', 65, "NEWYEAR27")
  await app.sleep(250)
  await keys(app, "Esc", 60, true)
  await text(app, ":w", 80, ":w")
  await keys(app, "Enter", 60, true)
  await app.see(/Changes \(2\)/)
  await app.quiet(1000)

  app.mark("queue")
  await app.sleep(700)
  await keys(app, "g3")
  await app.quiet(2000)

  app.mark("review")
  await app.sleep(200)
  await keys(app, "a")
  await app.see(/Review 2 changes/)
  await app.sleep(2700)
  app.mark("apply")
  await app.sleep(100)
  await keys(app, "Enter")
  await app.see(/2 changes applied/)
  await app.quiet(1500)

  await keys(app, "Esc", 100, true)
  await keys(app, "g4 j j", 80, true)
  await app.quiet(300)
  app.mark("chart")
  await app.sleep(150)
  await keys(app, "Enter")
  await app.see(/bar · 10 rows/)
  await app.quiet(2200)

  app.mark("theme")
  await app.sleep(250)
  await text(app, ":theme", 60, ":theme")
  await app.sleep(60)
  await keys(app, "Enter", 60)
  await app.see(/onedark_light/)
  await app.sleep(300)
  // Each theme is drawn as soon as the cursor is on it. The one to keep is the first of the list.
  await keys(app, "j j j j", 300)
  await app.sleep(60)
  app.type("gg", "gg")
  await app.sleep(700)
  await keys(app, "Enter")
  await app.quiet(2000)
  app.mark("end")
}
