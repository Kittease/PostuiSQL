// The time axis: reads the dates of a result, and chooses the ones to write under a chart.
//
// Times are milliseconds as if every clock were in UTC. The offset of a `timestamptz` is left out,
// so the axis shows the same hours as the rows.
import { widthOf } from "tui"
import { type PlacedLabel, type PointLabel, placeAll } from "./labels.ts"

const second = 1000
const minute = 60 * second
const hour = 60 * minute
const day = 24 * hour

const pattern =
  /^(\d{4,6})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?(?:Z|[+-]\d{2}(?::?\d{2}){0,2})?)?$/

/** The start of a day. `Date.UTC` would read the year 50 as 1950. */
function dayOf(year: number, month: number, date: number): number {
  return new Date(0).setUTCFullYear(year, month, date)
}

/** Reads a date or a timestamp as the server writes it, or returns null. */
export function parseTime(text: string): number | null {
  const match = pattern.exec(text)
  if (match === null) {
    return null
  }
  const month = Number(match[2] ?? "") - 1
  const date = Number(match[3] ?? "")
  const start = dayOf(Number(match[1] ?? ""), month, date)
  const read = new Date(start)
  // A day that does not exist, such as February 30, would become one of the next month.
  if (Number.isNaN(start) || read.getUTCMonth() !== month || read.getUTCDate() !== date) {
    return null
  }
  const [hours, minutes] = [Number(match[4] ?? "0"), Number(match[5] ?? "0")]
  const seconds = Number(match[6] ?? "0")
  if (hours > 23 || minutes > 59 || seconds >= 60) {
    return null
  }
  return start + hours * hour + minutes * minute + Math.floor(seconds * second)
}

/** The times of some categories, or null unless all of them are dates. */
export function timesOf(categories: readonly string[]): readonly number[] | null {
  const times: number[] = []
  for (const category of categories) {
    const time = parseTime(category)
    if (time === null) {
      return null
    }
    times.push(time)
  }
  return times.length === 0 ? null : times
}

/** What separates two ticks: a duration, or a number of months, which have no fixed duration. */
interface Step {
  /** In milliseconds; an average for months. */
  readonly size: number
  /** 0 for a duration. */
  readonly months: number
}

const monthNames = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ")
const durations = [
  ...[1, 5, 15, 30].map((count) => count * second),
  ...[1, 5, 15, 30].map((count) => count * minute),
  ...[1, 3, 6, 12].map((count) => count * hour),
  ...[1, 2, 7, 14].map((count) => count * day),
]
const years = [1, 10, 100, 1000, 10_000, 100_000].flatMap((power) => [power, 2 * power, 5 * power])
const monthCounts = [1, 3, 6, ...years.map((count) => count * 12)]

/** From the closest ticks to the furthest apart. */
const steps: readonly Step[] = [
  ...durations.map((size): Step => ({ size, months: 0 })),
  ...monthCounts.map((months): Step => ({ size: months * 30.4 * day, months })),
]

function isMidnight(time: number): boolean {
  return time % day === 0
}

function isMonthStart(time: number): boolean {
  return isMidnight(time) && new Date(time).getUTCDate() === 1
}

function isYearStart(time: number): boolean {
  return isMonthStart(time) && new Date(time).getUTCMonth() === 0
}

/** The closest ticks worth having: days have no hours, and months no days. */
function finestStep(times: readonly number[]): Step {
  let step: Step = { size: second, months: 0 }
  if (times.every(isYearStart)) {
    step = { size: 12 * 30.4 * day, months: 12 }
  } else if (times.every(isMonthStart)) {
    step = { size: 30.4 * day, months: 1 }
  } else if (times.every(isMidnight)) {
    step = { size: day, months: 0 }
  } else if (times.every((time) => time % minute === 0)) {
    step = { size: minute, months: 0 }
  }
  return step
}

/** The round times from `first` to `last`. Weeks start on Monday. */
function roundTimes(step: Step, first: number, last: number): number[] {
  const times: number[] = []
  if (step.months > 0) {
    const start = new Date(first)
    const from = start.getUTCFullYear() * 12 + start.getUTCMonth()
    let at = Math.floor(from / step.months) * step.months
    let time = dayOf(0, at, 1)
    while (time <= last) {
      if (time >= first) {
        times.push(time)
      }
      at += step.months
      time = dayOf(0, at, 1)
    }
    return times
  }
  // The first Monday of the epoch is its fifth day.
  const origin = step.size % (7 * day) === 0 ? 4 * day : 0
  let time = Math.ceil((first - origin) / step.size) * step.size + origin
  while (time <= last) {
    times.push(time)
    time += step.size
  }
  return times
}

function twoDigits(value: number): string {
  return String(value).padStart(2, "0")
}

/** The text of a tick. */
interface TickLabel {
  readonly text: string
  /** Whether it is longer than most, to say in which year or on which day the next ones are. */
  readonly major: boolean
}

/** Writes a tick as precisely as its step. What did not change since the last one is left out. */
function labelOf(time: number, previous: number | null, step: Step): TickLabel {
  const date = new Date(time)
  const year = String(date.getUTCFullYear())
  if (step.months >= 12) {
    return { text: year, major: false }
  }
  const before = previous === null ? null : new Date(previous)
  const newYear = before?.getUTCFullYear() !== date.getUTCFullYear()
  const month = monthNames[date.getUTCMonth()] ?? ""
  if (step.months > 0) {
    return { text: newYear ? `${month} ${year}` : month, major: newYear }
  }
  const dayText = `${month} ${date.getUTCDate()}${newYear ? ` ${year}` : ""}`
  if (step.size >= day) {
    return { text: dayText, major: newYear }
  }
  if (previous !== null && Math.floor(previous / day) === Math.floor(time / day)) {
    return { text: clockOf(date, step), major: false }
  }
  return { text: isMidnight(time) ? dayText : `${dayText} ${clockOf(date, step)}`, major: true }
}

function clockOf(date: Date, step: Step): string {
  const seconds = step.size < minute ? `:${twoDigits(date.getUTCSeconds())}` : ""
  return `${twoDigits(date.getUTCHours())}:${twoDigits(date.getUTCMinutes())}${seconds}`
}

/** Labels contain spaces, so one column between two of them would not separate them. */
const gap = 2

/** Places ticks, or returns null when they are too close. A major one hides those it touches. */
function placeTicks(
  times: readonly number[],
  step: Step,
  columns: number,
  columnOf: (time: number) => number,
): readonly PlacedLabel[] | null {
  const majors: PointLabel[] = []
  const minors: PointLabel[] = []
  let previous: number | null = null
  for (const time of times) {
    const { text, major } = labelOf(time, previous, step)
    const list = major ? majors : minors
    list.push({ center: columnOf(time), text })
    previous = time
  }
  const long = placeAll(majors, columns, gap)
  const short = placeAll(minors, columns, gap)
  if (long === null || short === null) {
    return null
  }
  const isFree = ({ column, text }: PlacedLabel) =>
    long.every(
      (one) =>
        column >= one.column + widthOf(one.text) + gap ||
        one.column >= column + widthOf(text) + gap,
    )
  return [...long, ...short.filter(isFree)].sort((a, b) => a.column - b.column)
}

/**
 * Places the labels of a time axis that is `columns` wide. They are round times, as close to each
 * other as they can be without touching. When fewer than two would fit, the first and the last
 * time are written instead. `columnOf` tells where a time is.
 */
export function placeTimes(
  times: readonly number[],
  columns: number,
  columnOf: (time: number) => number,
): readonly PlacedLabel[] {
  const first = times.reduce((least, time) => Math.min(least, time), Number.POSITIVE_INFINITY)
  const last = times.reduce((most, time) => Math.max(most, time), Number.NEGATIVE_INFINITY)
  const finest = finestStep(times)
  for (const step of steps) {
    // The shortest label is a month, with its gap. Closer ticks need not be listed.
    if (step.size < finest.size || (last - first) / step.size > columns / 3) {
      continue
    }
    const ticks = roundTimes(step, first, last)
    // The first label is long. When it touches the next day or year, start from that one.
    const next = ticks.findIndex(
      (time, index) => index > 0 && labelOf(time, ticks[index - 1] ?? null, step).major,
    )
    const placed =
      placeTicks(ticks, step, columns, columnOf) ??
      (next < 0 ? null : placeTicks(ticks.slice(next), step, columns, columnOf))
    if (placed !== null && placed.length > 1) {
      return placed
    }
  }
  const ends = first === last ? [first] : [first, last]
  return (
    placeTicks(ends, finest, columns, columnOf) ??
    placeTicks([first], finest, columns, columnOf) ??
    []
  )
}
