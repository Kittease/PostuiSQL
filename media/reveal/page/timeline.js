// What the video shows, and when. Times are in seconds, those of the video unless it is said.

/** The length of the video. */
export const duration = 30

/** When the pen draws each sheet. The camera shows one at a time, and stays a little on each. */
export const sheets = [
  { file: "1-profiles", from: 0.15, to: 0.95 },
  { file: "2-schema", from: 1.7, to: 2.7 },
  { file: "3-changes", from: 3.45, to: 4.1 },
  { file: "4-queries", from: 4.85, to: 5.55 },
  { file: "5-sql", from: 6.3, to: 6.95 },
  { file: "6-results", from: 7.7, to: 8.8 },
]

/** How long the camera takes from one sheet to the next: it leaves just in time for the pen. */
export const travel = 0.36

/** The camera steps back, the sheets come together, and the program takes their place. */
export const assembly = { back: 9.5, together: 10.5, landed: 12, handedOver: 12.9 }

const whole = { column: 66, row: 18, zoom: 1 }

/**
 * The parts of the recording, one after the other, at the speed they were recorded. `in` is counted
 * from the mark, and `length` says how long it lasts. The camera looks at a cell.
 */
const clips = [
  { mark: "start", in: 0, length: 0.9, look: whole },
  { mark: "browse", in: 0, length: 1.8, caption: "Browse your tables" },
  {
    mark: "edit",
    in: 0,
    length: 2.8,
    caption: "Edit in place",
    look: { column: 72, row: 21, zoom: 1.45 },
  },
  {
    mark: "review",
    in: 0,
    length: 2.8,
    caption: "Read the SQL, then apply it",
    look: { column: 50, row: 18, zoom: 1.35 },
  },
  { mark: "chart", in: 0, length: 2.2, caption: "See your queries as charts", look: whole },
  { mark: "theme", in: 0.1, length: 2.5, caption: "Pick your theme" },
]

let at = assembly.landed
/** The clips, with the time each one starts at. The first one is under the drawing at first. */
export const app = clips.map((clip) => {
  const placed = { ...clip, from: at, to: at + clip.length }
  at = placed.to
  return placed
})

/** The logo starts when the last clip ends. It has the last five seconds. */
export const endCard = at
