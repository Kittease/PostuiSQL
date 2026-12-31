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
  await app.quiet(900)

  app.mark("start")
  await app.sleep(1000)

  app.mark("browse")
  await app.sleep(150)
  app.type("j", "j")
  for (let row = 0; row < 27; row += 1) {
    await app.sleep(48)
    app.type("j")
  }
  await app.quiet(600)

  // The cell to edit is far from the edges, so that its suggestions have room.
  await keys(app, "k k k k k k k k k k k k", 40, true)
  await keys(app, "l l", 60, true)
  await app.quiet(400)
  app.mark("edit")
  await app.sleep(600)
  await keys(app, "i", 650)
  await keys(app, "Ctrl+u", 60, true)
  await text(app, "ref", 150, "ref")
  await app.see(/│ refunded │/)
  await app.sleep(500)
  await keys(app, "Enter")
  await app.see(/Changes \(1\)/)
  await app.quiet(1200)

  await keys(app, "g3", 200, true)
  await app.quiet(300)
  app.mark("review")
  await app.sleep(150)
  await keys(app, "a")
  await app.see(/Review 1 change/)
  await app.sleep(1750)
  await keys(app, "Enter")
  await app.see(/1 change applied/)
  await app.quiet(1200)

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
  await text(app, ":theme dark", 75, ":theme dark")
  await app.sleep(250)
  await keys(app, "Enter")
  await app.quiet(2500)
  app.mark("end")
}
