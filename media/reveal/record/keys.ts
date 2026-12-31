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

/** The pictures of the scroll, at the rate of the video, and the rows it goes down in all. */
const scrolled = { pictures: 180, rows: 3088 }

/**
 * Goes down in one move that gets faster, then slower, from a time of `performance.now()`. There is
 * one step for each picture of the video, and each step has a row or more, so that no picture is
 * the same as the one before. It starts 0.635 s after its mark: the pictures of the video then fall
 * 15 ms after each step. The program has drawn it after 3 to 10 ms, and the next one comes later.
 */
async function scroll(app: Recording, from: number): Promise<void> {
  const { pictures, rows } = scrolled
  let done = 0
  for (let step = 1; step <= pictures; step += 1) {
    const share = step / pictures
    const eased = share * share * (3 - 2 * share)
    const row = Math.round(step + (rows - pictures) * eased)
    const wait = from + ((step - 1) * 1000) / 60 - performance.now()
    await app.sleep(Math.max(0, wait))
    app.type("j".repeat(row - done), step === 1 ? "j" : undefined)
    done = row
  }
}

/**
 * How far up the order to edit is: one that is pending, near the middle of the screen, above one
 * without a gift nor a coupon.
 */
function rowsUpToEdit(app: Recording): number {
  const lines = app.screen().split("\n")
  const current = lines.findLastIndex((line) => line.includes("◻"))
  const found = lines.findIndex((line, row) => {
    const next = lines[row + 1] ?? ""
    return (
      row >= 14 &&
      row <= 20 &&
      line.includes("→  pending") &&
      next.includes('{"gift":false,"coupon":null')
    )
  })
  if (found < 0 || found > current) {
    throw new Error(`There is no order to edit on the screen:\n${lines.join("\n")}`)
  }
  return current - found
}

/** The whole visit. Each mark is a beat of `page/timeline.js`. */
export async function visit(app: Recording): Promise<void> {
  // Before the video: a table is open and sorted, and its text says what its chart is.
  await app.see(/not connected/)
  await app.quiet(400)
  await keys(app, "Enter", 60, true)
  await app.see(/▾ audit/)
  await app.quiet(500)
  await keys(app, "g2", 60, true)
  await text(app, "/orders", 20)
  await keys(app, "Enter Enter", 60, true)
  await app.see(/of 20000/)
  await keys(app, "g6", 60, true)
  await keys(app, "s s", 200, true)
  await app.see(/ORDER BY id DESC/)
  await keys(app, "Esc", 60, true)
  await keys(app, "g5 O", 60, true)
  await text(app, "-- @chart stacked-bar x=status y=total series=status", 5)
  await keys(app, "Esc g6", 60, true)
  await keys(app, "j j j j j j j j j j j j", 40, true)
  await app.quiet(900)

  app.mark("start")
  await app.sleep(1200)

  app.mark("scroll")
  await scroll(app, performance.now() + 635)
  await app.quiet(350)

  // The order to edit is in the middle of the screen, so that its suggestions have room.
  app.mark("edit")
  for (let up = rowsUpToEdit(app); up > 0; up -= 1) {
    app.type("k")
    await app.sleep(17)
  }
  await keys(app, "l l", 60, true)
  await app.sleep(150)
  await keys(app, "i", 500)
  await keys(app, "Ctrl+u", 60, true)
  await text(app, "shi", 130, "shipped")
  await app.see(/│ shipped │/)
  await app.sleep(300)
  await keys(app, "Enter")
  await app.see(/Changes \(1\)/)
  await app.quiet(700)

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
  await app.quiet(1700)

  await keys(app, "g6", 60, true)
  await app.quiet(300)
  app.mark("structure")
  await app.sleep(500)
  await keys(app, "]")
  await app.see(/Constraint/)
  await app.quiet(2600)

  app.mark("chart")
  await app.sleep(300)
  await keys(app, "]")
  await app.see(/stacked-bar ·/)
  await app.quiet(2800)

  app.mark("theme")
  await app.sleep(250)
  await text(app, ":theme", 60, ":theme")
  await app.sleep(60)
  await keys(app, "Enter", 60)
  await app.see(/onedark_light/)
  await app.sleep(300)
  // Each theme is drawn as soon as the cursor is on it. The one to keep is the first of the list.
  await keys(app, "j j j j", 420)
  await app.sleep(60)
  app.type("gg", "gg")
  await app.sleep(800)
  await keys(app, "Enter")
  await app.quiet(2000)
  app.mark("end")
}
