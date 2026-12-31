// What the video shows, and when. Times are in seconds, those of the video unless it is said.

/** The length of the video. */
export const duration = 29.9

/** The pen goes from sheet to sheet. */
export const sheets = [
  { file: "1-profiles", from: 0.1, to: 0.8 },
  { file: "2-schema", from: 0.95, to: 1.7 },
  { file: "3-changes", from: 1.85, to: 2.5 },
  { file: "4-queries", from: 2.65, to: 3.3 },
  { file: "5-sql", from: 3.5, to: 4.15 },
  { file: "6-results", from: 4.3, to: 5.15 },
]

export const assembly = { back: 5.15, together: 5.95, landed: 7.4, handedOver: 7.8 }

const whole = { column: 66, row: 18, zoom: 1 }
const grid = { column: 68, row: 17, zoom: 1.28 }
const editor = { column: 84, row: 9, zoom: 1.4 }

/**
 * The parts of the recordings, one after the other. `in` is counted from the mark, `rate` says how
 * many seconds of the recording go by in one second of the video, and `length` how long it lasts.
 * The camera looks at a cell. It moves there during the first part of the clip.
 */
const clips = [
  { mark: "connect", in: 0.32, length: 0.5, caption: "Connect. Find a table.", look: whole },
  { mark: "find", in: 0, length: 0.85, rate: 1.15 },
  {
    mark: "scroll",
    in: 0.2,
    length: 0.85,
    rate: 1.75,
    caption: "A million rows, to the very last",
  },
  { mark: "last", in: 0.12, length: 0.5 },
  { mark: "search", in: 0, length: 0.8, caption: "Search in the rows" },
  {
    mark: "orders",
    in: 0.35,
    length: 0.25,
    rate: 2.9,
    caption: "Sort and filter. The SQL follows.",
  },
  { mark: "sort", in: 0.1, length: 0.55, rate: 1.4, look: grid },
  { mark: "filter", in: 0, length: 1.2, rate: 1.82 },
  {
    mark: "edit",
    in: 0.1,
    length: 1.0,
    rate: 1.25,
    caption: "Edit in place. Nothing is written yet.",
  },
  { mark: "insert", in: 0, length: 0.75, rate: 1.65 },
  { mark: "delete", in: 0, length: 0.4, rate: 1.4 },
  {
    mark: "review",
    in: 0.05,
    length: 1.05,
    rate: 1.15,
    caption: "Read the SQL, then apply it",
    look: whole,
  },
  { mark: "apply", in: -0.05, length: 0.55 },
  { mark: "follow", in: 0.3, length: 0.75, caption: "Follow a foreign key, and back" },
  { mark: "back", in: -0.05, length: 0.35 },
  { mark: "relations", in: 0.12, length: 1.0, rate: 1.57, caption: "See how the tables relate" },
  {
    mark: "type",
    in: -0.05,
    length: 1.45,
    rate: 1.86,
    caption: "Write SQL with vim keys",
    look: editor,
  },
  { mark: "format", in: -0.05, length: 0.5 },
  { mark: "run", in: -0.05, length: 0.4, look: whole },
  { mark: "export", in: 0.08, length: 0.8, rate: 1.1, caption: "Export what you see" },
  { mark: "explain", in: 0.1, length: 0.95, rate: 1.15, caption: "See where the time goes" },
  { mark: "chart", in: 0.4, length: 0.8, caption: "Saved queries draw their chart" },
  {
    mark: "report",
    in: 0.05,
    length: 1.0,
    rate: 1.1,
    caption: "Reports, from files you can share",
  },
  // The settings are typed in between: the carriage of the plotter uncovers the result.
  { mark: "dark", in: 0.1, length: 0.9, caption: "Every colour is a setting", carriage: 0.5 },
  {
    ...{ recording: "shell", mark: "query", in: 0.05, length: 0.9, rate: 1.05 },
    ...{ caption: "Agents can read. Writing needs --write.", slide: 0.3 },
  },
  { recording: "shell", mark: "refused", in: 0, length: 1.2 },
]

let at = assembly.landed
/** The clips, with the time each one starts at. The first one is under the drawing at first. */
export const app = clips.map((clip) => {
  const placed = { recording: "app", rate: 1, ...clip, from: at, to: at + clip.length }
  at = placed.to
  return placed
})

/** The end card starts when the last clip ends. */
export const endCard = at
