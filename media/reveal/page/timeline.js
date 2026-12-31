// What the video shows, and when. Times are in seconds, those of the video unless it is said.

/**
 * When the pen draws the border of each panel, and when the camera is the nearest to it. The order
 * goes down the sidebar, then to the right and up: each panel is next to the one before. All of
 * them face the same way: only their depth is different, in pixels.
 */
export const sheets = [
  { file: "1-profiles", from: 0.1, to: 0.36, seen: [0, 0.2], depth: 110 },
  { file: "2-schema", from: 0.44, to: 0.82, seen: [0.55, 0.7], depth: -70 },
  { file: "3-changes", from: 0.9, to: 1.18, seen: [1, 1.1], depth: 130 },
  { file: "4-queries", from: 1.26, to: 1.54, seen: [1.35, 1.45], depth: -40 },
  { file: "6-results", from: 1.68, to: 2.16, seen: [1.85, 2], depth: -140 },
  { file: "5-sql", from: 2.26, to: 2.68, seen: [2.35, 2.5], depth: 90 },
]

/** The camera sees all the pieces, they slide together, and the program takes their place. */
export const assembly = { far: [2.9, 3], together: 2.85, landed: 4, handedOver: 4.7 }

/** The whole program: where the drawing left it, then a little smaller, above the caption. */
const whole = { zoom: 1 }
const framed = { zoom: 0.92 }
/** The panel on the right, with its five tabs. */
const results = { column: 78, row: 21, zoom: 1.22 }

/**
 * The parts of the recording, one after the other, at the speed they were recorded. `in` is counted
 * from the mark, and `length` says how long it lasts. The camera looks at a cell, or at the whole.
 * A clip without a caption continues the one before, and shows its keys beside the others. A clip
 * that `inserts` a word in the caption before, where one that it `replaces` was, says when, counted
 * from its start.
 */
const clips = [
  { mark: "start", in: 0, length: 0.9, look: whole },
  { mark: "scroll", in: 0, length: 3.9, caption: "Scroll through endless results", look: results },
  {
    mark: "edit",
    in: 0,
    length: 2.55,
    caption: "Edit them in place",
    look: { column: 72, row: 20, zoom: 1.45 },
  },
  {
    mark: "json",
    in: 0,
    length: 1.2,
    caption: "Edit anything in place",
    replaces: "them",
    inserts: "anything",
    insertsAt: 0.84,
    // The whole program, so that the editor is seen as it opens.
    look: framed,
  },
  { mark: "json", in: 1.2, length: 3, look: { column: 33, row: 6.5, zoom: 2.1 } },
  {
    mark: "queue",
    in: 0,
    length: 2.5,
    caption: "Your changes are queued",
    look: { column: 24, row: 21, zoom: 2.1 },
  },
  {
    mark: "review",
    in: 0,
    length: 2.95,
    caption: "Review the SQL, then apply it",
    look: { column: 52, row: 17, zoom: 1.25 },
  },
  { mark: "apply", in: 0, length: 1.7, look: framed },
  {
    mark: "structure",
    in: 0,
    length: 2.8,
    caption: "Inspect your table definitions",
    look: results,
  },
  { mark: "chart", in: 0, length: 2.8, caption: "And visualize your results" },
  { mark: "theme", in: 0, length: 4.6, caption: "All that from a beautiful TUI", look: framed },
]

let at = assembly.landed
/** The clips, with the time each one starts at. The first one is under the drawing at first. */
export const app = clips.map((clip) => {
  const placed = { ...clip, from: at, to: at + clip.length }
  at = placed.to
  return placed
})

/** The logo starts when the last clip ends. It is complete after five seconds, and stays. */
export const endCard = at

/** The length of the video. */
export const duration = endCard + 6.5
