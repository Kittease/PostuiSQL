// What the video shows, and when. Times are in seconds, those of the video unless it is said.

/** The length of the video. */
export const duration = 30

/**
 * When the pen draws each panel, and when the camera is in front of it. The order goes down the
 * sidebar, then to the right and up: each panel is next to the one before. All of them face the
 * same way: only their depth is different, in pixels.
 */
export const sheets = [
  { file: "1-profiles", from: 0.15, to: 0.95, seen: [0, 0.7], depth: 110 },
  { file: "2-schema", from: 1.15, to: 2.2, seen: [1.3, 1.95], depth: -70 },
  { file: "3-changes", from: 2.4, to: 3, seen: [2.45, 2.8], depth: 130 },
  { file: "4-queries", from: 3.2, to: 3.95, seen: [3.25, 3.65], depth: -40 },
  { file: "6-results", from: 4.3, to: 5.6, seen: [4.75, 5.3], depth: -140 },
  { file: "5-sql", from: 5.85, to: 6.6, seen: [6.05, 6.4], depth: 90 },
]

/** The camera sees all the pieces, they slide together, and the program takes their place. */
export const assembly = { far: [7.15, 7.4], together: 7.4, landed: 9.1, handedOver: 10 }

/** The whole program: where the drawing left it, then a little smaller, above the caption. */
const whole = { zoom: 1 }
const framed = { zoom: 0.92 }

/**
 * The parts of the recording, one after the other, at the speed they were recorded. `in` is counted
 * from the mark, and `length` says how long it lasts. The camera looks at a cell, or at the whole.
 */
const clips = [
  { mark: "start", in: 0, length: 0.9, look: whole },
  {
    mark: "edit",
    in: 0,
    length: 2.5,
    caption: "Edit in place",
    look: { column: 72, row: 19, zoom: 1.45 },
  },
  {
    mark: "date",
    in: 0,
    length: 2.7,
    caption: "Edit in place",
    look: { column: 86, row: 19, zoom: 1.45 },
  },
  {
    mark: "queue",
    in: 0,
    length: 2.2,
    caption: "Changes wait in a queue",
    look: { column: 24, row: 21, zoom: 2.1 },
  },
  {
    mark: "review",
    in: 0,
    length: 2.4,
    caption: "Review the SQL, then apply it",
    look: { column: 52, row: 17, zoom: 1.25 },
  },
  // It keeps the caption of the clip before, which shows the keys of both.
  { mark: "apply", in: 0, length: 1.4, look: framed },
  { mark: "chart", in: 0, length: 1.5, caption: "See your queries as charts" },
  { mark: "theme", in: 0.1, length: 2.3, caption: "Customize your experience" },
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
