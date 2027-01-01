// How what a user types becomes a value of MySQL or MariaDB. The servers can be lenient, and then
// store another value than the one they are given, so what cannot be right is refused here.
import { type Codec, InvalidValueError, type TextValue } from "../../core/index.ts"
import { storableFloat } from "./literal.ts"

/** Quotes an input for a message, on one line and cut when it is long. */
function shown(input: string): string {
  return JSON.stringify(input.length > 40 ? `${input.slice(0, 40)}…` : input)
}

/** The error for an input that is not written as its type wants. `help` says how to write it. */
function invalid(typeName: string, input: string, help: string): InvalidValueError {
  return new InvalidValueError(typeName, `${shown(input)} is not a valid ${typeName}. ${help}`)
}

/** A codec whose values stay as the server writes them. */
function plainCodec(
  typeName: string,
  kind: TextValue["kind"],
  encode: (input: string) => string,
): Codec {
  return { typeName, kind, decode: (text) => ({ kind, text }), encode }
}

/** A codec for text. The server checks its length. */
export function textCodec(typeName: string): Codec {
  return plainCodec(typeName, "text", (input) => input)
}

/** The codec of a type that is not known. The text goes through in both directions. */
export function unknownCodec(typeOid: number): Codec {
  return plainCodec(`type ${typeOid}`, "unknown", (input) => input)
}

/** Writes a whole number without useless zeros, or returns null for anything else. */
function readInteger(input: string): string | null {
  const match = /^([+-]?)0*(\d+)$/.exec(input.trim())
  if (match === null) {
    return null
  }
  const digits = match[2] ?? ""
  return match[1] === "-" && digits !== "0" ? `-${digits}` : digits
}

/** Whether a whole number is between two others. Digits are compared as text, never converted. */
function isBetween(integer: string, min: string, max: string): boolean {
  const isNegative = integer.startsWith("-")
  const digits = isNegative ? integer.slice(1) : integer
  const limit = isNegative ? min.replace("-", "") : max
  return digits.length < limit.length || (digits.length === limit.length && digits <= limit)
}

/** A codec for whole numbers between two limits. */
export function integerCodec(typeName: string, min: string, max: string): Codec {
  return plainCodec(typeName, "number", (input) => {
    const integer = readInteger(input)
    if (integer === null) {
      throw invalid(typeName, input, "Write a whole number, such as 42.")
    }
    if (!isBetween(integer, min, max)) {
      throw new InvalidValueError(
        typeName,
        `${shown(input)} is out of range for ${typeName}. It goes from ${min} to ${max}.`,
      )
    }
    return integer
  })
}

/**
 * The codec of `TINYINT(1)`, the type that `BOOLEAN` creates. It holds any number of a `TINYINT`, and
 * some applications use it for that: a value that is neither 0 nor 1 stays a number.
 */
export const booleanCodec: Codec = {
  typeName: "boolean",
  kind: "boolean",
  decode: (text) =>
    text === "t" || text === "f"
      ? { kind: "boolean", value: text === "t" }
      : { kind: "unknown", text },
  encode(input) {
    const word = input.trim().toLowerCase()
    if (/^(?:t|true|y|yes|on)$/.test(word)) {
      return "t"
    }
    if (/^(?:f|false|n|no|off)$/.test(word)) {
      return "f"
    }
    const integer = readInteger(word)
    if (integer === null || !isBetween(integer, "-128", "127")) {
      throw invalid("boolean", input, "Write true or false, or a number from -128 to 127.")
    }
    return integer === "1" ? "t" : integer === "0" ? "f" : integer
  },
}

/** The codec of `YEAR`. All its digits count: the servers read `0` as 2000, and `0000` as zero. */
export const yearCodec: Codec = plainCodec("year", "number", (input) => {
  const text = input.trim()
  const year = Number(text)
  if (!/^\d{4}$/.test(text) || (year !== 0 && (year < 1901 || year > 2155))) {
    throw invalid("year", input, "Write a year from 1901 to 2155, or 0000.")
  }
  return text
})

/** A number with decimals, as it is written. */
interface Decimal {
  /** Without useless zeros at its start. */
  readonly text: string
  readonly isZero: boolean
}

function readDecimal(typeName: string, input: string, isUnsigned: boolean): Decimal {
  const match = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(input.trim())
  const whole = match?.[2] ?? ""
  const fraction = match?.[3] ?? ""
  if (match === null || whole + fraction === "") {
    throw invalid(typeName, input, "Write a number, such as 12.5.")
  }
  const isZero = !/[1-9]/.test(whole + fraction)
  const isNegative = match[1] === "-" && !isZero
  if (isNegative && isUnsigned) {
    throw new InvalidValueError(
      typeName,
      `${shown(input)} is out of range for ${typeName}. It starts from 0.`,
    )
  }
  const digits = whole.replace(/^0+(?=\d)/, "").padStart(1, "0")
  const decimals = fraction === "" ? "" : `.${fraction}`
  const exponent = match[4] === undefined ? "" : `e${match[4]}`
  return { text: `${isNegative ? "-" : ""}${digits}${decimals}${exponent}`, isZero }
}

/** A codec for `DECIMAL`. Digits are never converted, so none is lost. */
export function decimalCodec(typeName: string, isUnsigned: boolean): Codec {
  return plainCodec(typeName, "number", (input) => readDecimal(typeName, input, isUnsigned).text)
}

/** A codec for `FLOAT` when `isSingle`, otherwise for `DOUBLE`. Neither has infinity or NaN. */
export function floatCodec(typeName: string, isSingle: boolean, isUnsigned: boolean): Codec {
  return plainCodec(typeName, "number", (input) => {
    const { text, isZero } = readDecimal(typeName, input, isUnsigned)
    const value = isSingle ? Math.fround(Number(text)) : Number(text)
    if (!Number.isFinite(value) || (value === 0 && !isZero)) {
      const way = value === 0 ? "further from" : "closer to"
      throw new InvalidValueError(
        typeName,
        `${shown(input)} is out of range for ${typeName}. Write a number that is ${way} zero.`,
      )
    }
    return isSingle ? storableFloat(text) : text
  })
}

/** The codec of `BIT`, whose values are written with their zeros and ones. */
export const bitCodec: Codec = plainCodec("bit", "text", (input) => {
  const text = input.trim()
  const bits = /^(?:b'([01]*)'|0b([01]+))$/i.exec(text)
  const digits = bits === null ? text : (bits[1] ?? bits[2] ?? "")
  if (!/^[01]{1,64}$/.test(digits)) {
    throw invalid("bit", input, "Write up to 64 zeros and ones, such as 101.")
  }
  return digits
})

/**
 * A codec for bytes, in hexadecimal. Text without `\x` is refused: its characters would be stored,
 * which is rarely what someone who typed `deadbeef` wants.
 */
export function bytesCodec(typeName: string): Codec {
  return {
    typeName,
    kind: "bytea",
    decode: (text) =>
      text.startsWith("\\x")
        ? { kind: "bytea", hex: text.slice(2), size: (text.length - 2) / 2 }
        : { kind: "unknown", text },
    encode(input) {
      const text = input.trim()
      const hex = text.slice(2).replace(/\s+/g, "").toLowerCase()
      if (text !== "" && (!/^\\x/i.test(text) || hex.length % 2 !== 0 || /[^\da-f]/.test(hex))) {
        throw invalid(
          typeName,
          input,
          "Write \\x and two hexadecimal digits per byte, as in \\x00ff.",
        )
      }
      return `\\x${hex}`
    },
  }
}

/** The codec of `JSON`. The text is checked, and sent as it was typed. */
export const jsonCodec: Codec = plainCodec("json", "json", (input) => {
  try {
    JSON.parse(input)
  } catch {
    throw invalid("json", input, 'Write JSON, such as {"a": 1}, with text in double quotes.')
  }
  return input
})

/** The codec of `UUID`, a type of MariaDB. */
export const uuidCodec: Codec = plainCodec("uuid", "uuid", (input) => {
  const digits = input.trim().toLowerCase().replaceAll("-", "")
  if (!/^[\da-f]{32}$/.test(digits)) {
    throw invalid(
      "uuid",
      input,
      "Write 32 hexadecimal digits, such as a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11.",
    )
  }
  const ends = [8, 12, 16, 20, 32]
  return ends.map((end, index) => digits.slice(ends[index - 1] ?? 0, end)).join("-")
})

/** The labels of a type for a message: the first ten. */
function listed(labels: readonly string[]): string {
  return `${labels.slice(0, 10).join(", ")}${labels.length > 10 ? ", …" : "."}`
}

/** A codec for an `ENUM`. The server finds a label whatever its case, and then writes its own. */
export function enumCodec(labels: readonly string[]): Codec {
  return plainCodec("enum", "enum", (input) => {
    const label =
      labels.find((one) => one === input) ??
      labels.find((one) => one.toLowerCase() === input.toLowerCase())
    if (label === undefined) {
      throw invalid("enum", input, `Choose one of: ${listed(labels)}`)
    }
    return label
  })
}

/** A codec for a `SET`: labels separated by commas, which no label can hold. */
export function setCodec(labels: readonly string[]): Codec {
  return plainCodec("set", "text", (input) => {
    if (input.trim() === "") {
      return ""
    }
    const wanted = new Set<string>()
    for (const part of input.split(",")) {
      const typed = part.trim().toLowerCase()
      const label = labels.find((one) => one.trim().toLowerCase() === typed)
      if (label === undefined) {
        throw invalid("set", input, `Separate labels with commas, among: ${listed(labels)}`)
      }
      wanted.add(label)
    }
    // As the server writes them, whatever the order they were typed in.
    return labels.filter((label) => wanted.has(label)).join(",")
  })
}

// Dates. Only one order of year, month and day is accepted, and the year has its four digits: the
// servers read `26-01-02` as 2026, and `01/02/2026` as an error or as a day without a year.

const daysOfMonths = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

/**
 * Writes a date with all its digits, or returns null when there is no such day. A month or a day can
 * be zero: old applications store such dates, and the server says whether it still takes them.
 */
function readDate(text: string): string | null {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text)
  if (match === null) {
    return null
  }
  const [, yearText = "", monthText = "", dayText = ""] = match
  const year = Number(yearText)
  const month = Number(monthText)
  const day = Number(dayText)
  const isLeap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const days = month === 0 ? 31 : (daysOfMonths[month - 1] ?? 0)
  if (month > 12 || day > days || (month === 2 && day === 29 && !isLeap)) {
    return null
  }
  return `${yearText}-${monthText.padStart(2, "0")}-${dayText.padStart(2, "0")}`
}

/** Writes a time with its seconds, or returns null when there is no such time. */
function readTime(text: string, lastHour: number): string | null {
  const match = /^(\d{1,3}):([0-5]\d)(?::([0-5]\d)(\.\d+)?)?$/.exec(text)
  if (match === null) {
    return null
  }
  const [, hour = "", minute = "", second = "00", fraction = ""] = match
  return Number(hour) > lastHour ? null : `${hour.padStart(2, "0")}:${minute}:${second}${fraction}`
}

/** The codec of `DATE`. */
export const dateCodec: Codec = plainCodec("date", "date", (input) => {
  const date = readDate(input.trim())
  if (date === null) {
    throw invalid("date", input, "Write it as 2026-12-30.")
  }
  return date
})

/** The codec of `TIME`, which is a duration too: it goes from -838:59:59 to 838:59:59. */
export const timeCodec: Codec = plainCodec("time", "time", (input) => {
  const text = input.trim()
  const isNegative = text.startsWith("-")
  const time = readTime(isNegative ? text.slice(1) : text, 838)
  if (time === null) {
    throw invalid("time", input, "Write it as 13:45 or 13:45:30, from -838:59:59 to 838:59:59.")
  }
  return isNegative ? `-${time}` : time
})

/** What stands for the time when the value is written. The servers only have a function for it. */
export const nowWord = "now"

/** A codec for `DATETIME` and `TIMESTAMP`. Neither keeps a time zone. */
export function dateTimeCodec(typeName: string): Codec {
  return plainCodec(typeName, "timestamp", (input) => {
    const text = input.trim()
    if (text.toLowerCase() === nowWord) {
      return nowWord
    }
    const parts = /^([\d-]+)(?:(?:T|\s+)([\d:.]+)\s*(.*))?$/i.exec(text)
    const date = readDate(parts?.[1] ?? "")
    const time = readTime(parts?.[2] ?? "00:00", 23)
    const zone = parts?.[3] ?? ""
    if (date === null || time === null) {
      throw invalid(typeName, input, "Write it as 2026-12-30 13:45:30.")
    }
    if (zone !== "") {
      throw new InvalidValueError(
        typeName,
        `A ${typeName} has no time zone, so ${shown(input)} would lose its own. Remove ${shown(zone)}.`,
      )
    }
    return `${date} ${time}`
  })
}
