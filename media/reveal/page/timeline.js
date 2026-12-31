// What the video shows, and when. Times are in seconds, those of the video unless it is said.

/** The length of the video. */
export const duration = 30

/**
 * When the pen draws each panel, and when the camera is in front of it. The order goes down the
 * sidebar, then to the right and up: each panel is next to the one before. All of them face the
 * same way: only their depth is different, in pixels.
 */
export const sheets = [
  { file: "1-profiles", from: 0.15, to: 0.6, seen: [0, 0.45], depth: 110 },
  { file: "2-schema", from: 0.78, to: 1.45, seen: [0.95, 1.25], depth: -70 },
  { file: "3-changes", from: 1.62, to: 2.05, seen: [1.7, 1.9], depth: 130 },
  { file: "4-queries", from: 2.2, to: 2.65, seen: [2.25, 2.5], depth: -40 },
  { file: "6-results", from: 2.9, to: 3.75, seen: [3.1, 3.5], depth: -140 },
  { file: "5-sql", from: 3.95, to: 4.45, seen: [4.05, 4.3], depth: 90 },
]

/** The camera sees all the pieces, they slide together, and the program takes their place. */
export const assembly = { far: [4.85, 5], together: 4.95, landed: 6.4, handedOver: 7.1 }

/** The whole program: where the drawing left it, then a little smaller, above the caption. */
const whole = { zoom: 1 }
const framed = { zoom: 0.92 }

/**
 * The parts of the recording, one after the other, at the speed they were recorded. `in` is counted
 * from the mark, and `length` says how long it lasts. The camera looks at a cell, or at the whole.
 * A clip without a caption continues the one before, and shows its keys beside the others.
 */
const clips = [
  { mark: "start", in: 0, length: 0.85, look: whole },
  {
    mark: "edit",
    in: 0,
    length: 2.45,
    caption: "Edit in place",
    look: { column: 72, row: 19, zoom: 1.45 },
  },
  {
    mark: "json",
    in: 0,
    length: 1.15,
    caption: "Edit JSON too",
    // The whole program, so that the editor is seen as it opens.
    look: framed,
  },
  { mark: "json", in: 1.15, length: 3.2, look: { column: 33, row: 6.5, zoom: 2.1 } },
  {
    mark: "queue",
    in: 0,
    length: 2.15,
    caption: "Changes wait in a queue",
    look: { column: 24, row: 21, zoom: 2.1 },
  },
  {
    mark: "review",
    in: 0,
    length: 2.6,
    caption: "Review the SQL, then apply it",
    look: { column: 52, row: 17, zoom: 1.25 },
  },
  { mark: "apply", in: 0, length: 1.35, look: framed },
  { mark: "chart", in: 0, length: 1.5, caption: "See your queries as charts" },
  { mark: "theme", in: 0.1, length: 3.35, caption: "Customize your experience" },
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
