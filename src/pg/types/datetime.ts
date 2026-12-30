import { type Codec, InvalidValueError, invalid, shown } from "./codec.ts"

// Only one order of year, month and day is accepted. The server would read 01/02/2026 as January
// or as February, depending on a setting that is not on the screen.

const dateHelp = "Write it as 2026-12-30."
const timeHelp = "Write it as 13:45 or 13:45:30."

/** The codec of `date`. */
export const dateCodec: Codec = {
  typeName: "date",
  kind: "date",
  decode: (text) => ({ kind: "date", text }),
  encode(input) {
    const { text, era } = splitEra(input)
    if (isDayWord(text) && era === "") {
      return text.toLowerCase()
    }
    const date = readDate(text, era !== "")
    if (date === null) {
      throw invalid("date", input, dateHelp)
    }
    return date + era
  },
}

/** The codec of `time` without time zone. */
export const timeCodec: Codec = {
  typeName: "time",
  kind: "time",
  decode: (text) => ({ kind: "time", text }),
  encode(input) {
    const text = input.trim()
    if (/^(?:now|allballs)$/i.test(text)) {
      return text.toLowerCase()
    }
    const time = readTime(text)
    if (time === null) {
      throw invalid("time", input, timeHelp)
    }
    return time
  },
}

/** A codec for `timestamp`, or `timestamptz` when `zoned`. */
export function timestampCodec(typeName: string, zoned: boolean): Codec {
  const help = zoned
    ? "Write it as 2026-12-30 13:45:30+01. Without an offset, the time zone of the session is used."
    : "Write it as 2026-12-30 13:45:30."
  return {
    typeName,
    kind: "timestamp",
    decode: (text) => ({ kind: "timestamp", text }),
    encode(input) {
      const { text, era } = splitEra(input)
      if (isDayWord(text) && era === "") {
        return text.toLowerCase()
      }
      const parts = /^([\d-]+)(?:(?:T|\s+)([\d:.]+)\s*(.*))?$/i.exec(text)
      const date = readDate(parts?.[1] ?? "", era !== "")
      const time = readTime(parts?.[2] ?? "00:00")
      const zone = readZone(parts?.[3] ?? "")
      if (date === null || time === null || zone === null) {
        throw invalid(typeName, input, help)
      }
      if (zone !== "" && !zoned) {
        // The server would ignore it and store another moment than the one typed.
        throw new InvalidValueError(
          typeName,
          `A ${typeName} has no time zone, so ${shown(input)} would lose its own. Remove ${shown(zone.trim())}.`,
        )
      }
      return `${date} ${time}${zone}${era}`
    },
  }
}

/** The codec of `interval`. The text is checked, and sent as it was typed. */
export const intervalCodec: Codec = {
  typeName: "interval",
  kind: "interval",
  decode: (text) => ({ kind: "interval", text }),
  encode(input) {
    const text = input.trim()
    if (!/^-?infinity$/i.test(text) && !isoInterval.test(text) && !isInterval(text)) {
      throw invalid("interval", input, "Write it as 1 year 2 months 3 days 04:05:06.")
    }
    return text
  },
}

function isDayWord(text: string): boolean {
  return /^(?:-?infinity|epoch|now|today|tomorrow|yesterday)$/i.test(text)
}

/** Separates the `BC` that the server writes last. `AD` means nothing and is dropped. */
function splitEra(input: string): { text: string; era: "" | " BC" } {
  const text = input.trim()
  const era = /\s(?:BC|AD)$/i.exec(text)?.[0]
  return era === undefined
    ? { text, era: "" }
    : {
        text: text.slice(0, -era.length).trimEnd(),
        era: era.trim().toUpperCase() === "BC" ? " BC" : "",
      }
}

/** Writes a date with all its digits, or returns null when there is no such day. */
function readDate(text: string, beforeChrist: boolean): string | null {
  const match = /^(\d{4,7})-(\d{1,2})-(\d{1,2})$/.exec(text)
  if (match === null) {
    return null
  }
  const [, yearText = "", monthText = "", dayText = ""] = match
  const year = Number(yearText)
  const month = Number(monthText)
  const day = Number(dayText)
  // The year before 1 is 1 BC, which is a leap year.
  const leapYear = beforeChrist ? year - 1 : year
  const leap = leapYear % 4 === 0 && (leapYear % 100 !== 0 || leapYear % 400 === 0)
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0
  if (year === 0 || day < 1 || day > days) {
    return null
  }
  const paddedYear = yearText.replace(/^0+/, "").padStart(4, "0")
  return `${paddedYear}-${monthText.padStart(2, "0")}-${dayText.padStart(2, "0")}`
}

/** Writes a time with its seconds, or returns null when there is no such time. */
function readTime(text: string): string | null {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d*))?)?$/.exec(text)
  if (match === null) {
    return null
  }
  const [, hour = "", minute = "", second = "00", fraction = ""] = match
  const rest = `${minute}:${second}${fraction.replace(/0+$/, "").replace(/^(?=.)/, ".")}`
  // Like the server, accept the end of the day and a leap second.
  const valid = Number(hour) < 24 && Number(minute) < 60 && Number(second) <= 60
  return valid || (hour === "24" && rest === "00:00") ? `${hour.padStart(2, "0")}:${rest}` : null
}

/** Writes an offset like the server does, and keeps a name such as `Europe/Paris`. */
function readZone(text: string): string | null {
  if (text === "") {
    return ""
  }
  if (/^z$/i.test(text)) {
    return "+00"
  }
  const offset = /^([+-])(\d{1,2})(?::?(\d{2})(?::?(\d{2}))?)?$/.exec(text)
  if (offset !== null) {
    const [, sign = "", hour = "", minute = "00", second = "00"] = offset
    const tail = second === "00" ? (minute === "00" ? "" : `:${minute}`) : `:${minute}:${second}`
    return sign + hour.padStart(2, "0") + tail
  }
  return /^[a-z][\w/+-]*$/i.test(text) ? ` ${text}` : null
}

const isoInterval = /^P(?=.)(?:-?\d+(?:\.\d+)?[YMWD])*(?:T(?:-?\d+(?:\.\d+)?[HMS])+)?$/

const units = new Set(
  `microsecond microseconds us usec usecs usecond useconds
  millisecond milliseconds ms msec msecs msecond mseconds
  second seconds s sec secs minute minutes m min mins hour hours h hr hrs
  day days d week weeks w month months mon mons year years y yr yrs
  decade decades dec decs century centuries c cent
  millennium millennia mil mils`.split(/\s+/),
)

/** Tells whether the text is a series of quantities, such as `1 year -2 days 03:04:05`. */
function isInterval(input: string): boolean {
  const text = input.replace(/^@\s*/, "").replace(/\s+ago$/i, "")
  const part =
    /\s*(?:([+-]?\d+:[0-5]?\d(?::[0-5]?\d(?:\.\d*)?)?)|[+-]?\d+-\d{1,2}(?=\s|$)|(?:[+-]?\d+(?:\.\d*)?|\.\d+)(?:\s*([a-z]+))?)/iy
  let at = 0
  // A number without a unit is a count of days before a time, and of seconds at the end.
  let bare = false
  while (at < text.length) {
    part.lastIndex = at
    const match = part.exec(text)
    if (match === null) {
      return false
    }
    const time = match[1]
    const unit = match[2]
    if ((bare && time === undefined) || (unit !== undefined && !units.has(unit.toLowerCase()))) {
      return false
    }
    bare = unit === undefined && /^\s*[+-]?[\d.]+$/.test(match[0])
    at = part.lastIndex
    if (at < text.length && !/\s/.test(text.charAt(at))) {
      return false
    }
  }
  return at > 0
}
