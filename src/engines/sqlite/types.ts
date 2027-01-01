// The types of SQLite, as the interface asks about them. A column takes values of any class, whatever
// it declares: a codec reads each value by its own text, and keeps what is typed from becoming a
// value that the user did not mean.
import {
  type Codec,
  type DecodedValue,
  type FilterOperator,
  InvalidValueError,
  type TextUse,
  type TypeDefinition,
  type TypeRegistry,
  type ValueKind,
  type ValueOutput,
} from "../../core/index.ts"
import {
  affinityOf,
  affinityOfName,
  classOf,
  declaredOf,
  declaredStep,
  fitsInteger,
  isBytes,
  realText,
  typeNumbers,
} from "./values.ts"

/** What a type is to a user. SQLite itself only knows the affinity. */
type Meaning =
  /** Any value. */
  | "any"
  /** Numbers only. */
  | "number"
  /** 0 and 1, which can be typed as false and true. */
  | "boolean"
  | "text"
  | "bytes"
  | "json"
  | "date"
  | "time"
  /** A name that says nothing, such as `UUID`: SQLite makes numbers of what looks like one. */
  | "other"

const plainNames: ReadonlyMap<number, string> = new Map([
  [typeNumbers.any, "ANY"],
  [typeNumbers.integer, "INTEGER"],
  [typeNumbers.real, "REAL"],
  [typeNumbers.text, "TEXT"],
  [typeNumbers.blob, "BLOB"],
  [typeNumbers.numeric, "NUMERIC"],
])

/** The names that a parameter can be declared with although no column was read with them. */
const usualNames = [
  ...["INT", "BIGINT", "SMALLINT", "TINYINT"],
  ...["DOUBLE", "DOUBLE PRECISION", "FLOAT", "DECIMAL"],
  ...["VARCHAR", "CHAR", "CLOB"],
  ...["BOOLEAN", "BOOL", "DATE", "TIME", "DATETIME", "TIMESTAMP", "JSON"],
]

function definitionOf(oid: number, name: string): TypeDefinition {
  return { kind: "other", oid, name, arrayOid: 0, delimiter: "," }
}

/** The types that every connection knows, with their numbers. */
export const knownTypes: readonly TypeDefinition[] = [
  ...[...plainNames].map(([oid, name]) => definitionOf(oid, name)),
  ...usualNames.map((name, index) => definitionOf(declaredNumber(index + 1, name), name)),
]

/** The number of a declared type, from its place among those that are not in `typeNumbers`. */
export function declaredNumber(place: number, name: string): number {
  return place * declaredStep + affinityOfName(name)
}

function meaningOf(typeOid: number, name: string): Meaning {
  if (/json/i.test(name) && affinityOf(typeOid) !== typeNumbers.blob) {
    return "json"
  }
  switch (affinityOf(typeOid)) {
    case typeNumbers.any:
      return "any"
    case typeNumbers.text:
      return "text"
    case typeNumbers.blob:
      return "bytes"
    case typeNumbers.integer:
    case typeNumbers.real:
      return "number"
  }
  if (/^bool/i.test(name)) {
    return "boolean"
  }
  if (/^(?:numeric|decimal|dec|number|money|currency)\b/i.test(name)) {
    return "number"
  }
  return /^date$/i.test(name) ? "date" : /^time$/i.test(name) ? "time" : "other"
}

/** `date` and `time` only name the values that are texts: a date can also be kept as a number. */
function kindOf(meaning: Meaning): ValueKind {
  switch (meaning) {
    case "number":
    case "boolean":
      return "number"
    case "bytes":
      return "bytea"
    case "json":
    case "date":
    case "time":
      return meaning
    default:
      return "text"
  }
}

/** What SQLite reads as a number when a column converts its values: spaces around do not count. */
const numberPattern = /^[ \t\n\v\f\r]*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)[ \t\n\v\f\r]*$/i

/** Quotes an input for a message, on one line and cut when it is long. */
function shown(input: string): string {
  return JSON.stringify(input.length > 40 ? `${input.slice(0, 40)}…` : input)
}

function invalid(typeName: string, input: string, help: string): InvalidValueError {
  return new InvalidValueError(typeName, `${shown(input)} is not a valid ${typeName}. ${help}`)
}

/**
 * Writes a number as SQLite gives it back from a column of that type, or returns null for what it
 * does not read as a number. Throws for a number that it would change.
 */
function numberText(typeName: string, typeOid: number, input: string): string | null {
  const digits = numberPattern.exec(input)?.[1]
  if (digits === undefined) {
    return null
  }
  const isReal = affinityOf(typeOid) === typeNumbers.real
  if (!isReal && /^[+-]?\d+$/.test(digits)) {
    const whole = BigInt(digits.replace("+", ""))
    if (!fitsInteger(whole)) {
      throw new InvalidValueError(
        typeName,
        `${shown(input)} is out of range for an integer of SQLite, which would round it. It goes from -9223372036854775808 to 9223372036854775807.`,
      )
    }
    return String(whole)
  }
  const value = Number(digits)
  if (!Number.isFinite(value)) {
    throw new InvalidValueError(
      typeName,
      `${shown(input)} is out of range for a number of SQLite. Write a number that is closer to zero.`,
    )
  }
  // A column that is not REAL makes an integer of a number without decimals.
  return !isReal && Number.isInteger(value) && fitsInteger(BigInt(value))
    ? String(BigInt(value))
    : realText(value)
}

/** Bytes as they are typed, in the form of a value, or null when they are not written as bytes. */
function bytesText(input: string): string | null {
  const text = input.trim().replace(/\s+/g, "").toLowerCase()
  return isBytes(text) ? text : null
}

/** What is typed in a column without a type: what looks like a number is one, as in SQL. */
function anyText(input: string): string {
  if (/^-?(?:0|[1-9]\d*)\.\d+$/.test(input)) {
    return realText(Number(input))
  }
  return bytesText(input) ?? input
}

function jsonText(typeName: string, typeOid: number, input: string): string {
  try {
    JSON.parse(input)
  } catch {
    throw invalid(typeName, input, 'Write JSON, such as {"a": 1}, with text in double quotes.')
  }
  return affinityOf(typeOid) === typeNumbers.text
    ? input
    : (numberText(typeName, typeOid, input) ?? input)
}

function encoded(meaning: Meaning, typeName: string, typeOid: number, input: string): string {
  switch (meaning) {
    case "any":
      return anyText(input)
    case "text":
      return input
    case "json":
      return jsonText(typeName, typeOid, input)
    case "bytes": {
      const bytes = input.trim() === "" ? "\\x" : bytesText(input)
      if (bytes === null) {
        throw invalid(
          typeName,
          input,
          "Write \\x and two hexadecimal digits per byte, as in \\x00ff. To put a text in this column, write an UPDATE.",
        )
      }
      return bytes
    }
    case "boolean": {
      const word = input.trim().toLowerCase()
      if (word === "true" || word === "false") {
        return word === "true" ? "1" : "0"
      }
      const number = numberText(typeName, typeOid, input)
      if (number === null) {
        throw invalid(typeName, input, "Write true or false, which SQLite keeps as 1 and 0.")
      }
      return number
    }
    case "number": {
      const number = numberText(typeName, typeOid, input)
      if (number === null) {
        const example = affinityOf(typeOid) === typeNumbers.integer ? "42" : "12.5"
        throw invalid(typeName, input, `Write a number, such as ${example}.`)
      }
      return number
    }
    default:
      return numberText(typeName, typeOid, input) ?? bytesText(input) ?? input
  }
}

function decoded(text: string, typeOid: number, kind: ValueKind): DecodedValue {
  switch (classOf(text, typeOid)) {
    case "integer":
    case "real":
      return { kind: "number", text }
    case "blob":
      return { kind: "bytea", hex: text.slice(2), size: (text.length - 2) / 2 }
    default:
      // A text in a column of numbers or of bytes.
      return kind === "number" || kind === "bytea" || kind === "boolean" || kind === "array"
        ? { kind: "unknown", text }
        : { kind, text }
  }
}

function codecOf(typeOid: number, typeName: string): Codec {
  const meaning = meaningOf(typeOid, typeName)
  const kind = kindOf(meaning)
  return {
    typeName,
    kind,
    decode: (text) => decoded(text, typeOid, kind),
    encode: (input) => encoded(meaning, typeName, typeOid, input),
  }
}

const nullChecks: readonly FilterOperator[] = ["IS NULL", "IS NOT NULL"]
const comparisons: readonly FilterOperator[] = ["=", "<>", "<", "<=", ">", ">="]

/** LIKE ignores the case of the letters from A to Z, and there is no ILIKE. */
function operatorsOf(meaning: Meaning): readonly FilterOperator[] {
  const isPattern = meaning !== "number" && meaning !== "boolean" && meaning !== "bytes"
  // The codec of JSON refuses what is not JSON, and so a pattern.
  return isPattern && meaning !== "json"
    ? [...comparisons, "LIKE", "IN", ...nullChecks]
    : [...comparisons, "IN", ...nullChecks]
}

/** What is not always a number stays a text, and the writers check each value of the others. */
function outputOf(typeOid: number, meaning: Meaning): ValueOutput {
  const isInteger = affinityOf(typeOid) === typeNumbers.integer
  if (meaning === "boolean" || (meaning === "number" && isInteger)) {
    return "whole-number"
  }
  const isNumber = meaning === "number" || (meaning === "any" && declaredOf(typeOid) === typeOid)
  return isNumber ? "number" : "text"
}

/** `CHAR(36)` most often holds a code. */
function textUseOf(typeOid: number, name: string): TextUse | null {
  if (affinityOf(typeOid) !== typeNumbers.text || /json/i.test(name)) {
    return null
  }
  return /^(?:n|native |national )?char(?:acter)?\s*(?:\(|$)/i.test(name) ? "special" : "plain"
}

const unreadable =
  "its text has the character \uFFFD, which also stands for bytes that are not UTF-8, so what the file holds is not known. Write an UPDATE or a DELETE to change it"

const ambiguous =
  "SQLite holds it in another way than it looks: as text although it looks like a number or bytes, or as bytes in a column of text. Write an UPDATE or a DELETE to change it"

/** Says why a value cannot be written back as it was read, or null when it can. */
function lockOf(typeOid: number, text: string): string | null {
  if (classOf(text, typeOid) !== classOf(text, declaredOf(typeOid))) {
    return ambiguous
  }
  return text.includes("\uFFFD") ? unreadable : null
}

/** Creates a registry of the types that a connection met: `Connection.types`. */
export function createTypeRegistry(definitions: readonly TypeDefinition[] = []): TypeRegistry {
  const names = new Map<number, string>()
  const numbers = new Map<string, number>()
  for (const { oid, name } of [...knownTypes, ...definitions]) {
    names.set(oid, name)
    numbers.set(name.toUpperCase(), oid)
  }
  const nameOf = (typeOid: number): string => {
    const declared = declaredOf(typeOid)
    // A type can be met after this registry was made. Its affinity is in its number.
    return names.get(declared) ?? plainNames.get(affinityOf(declared)) ?? "ANY"
  }
  return {
    codec: (oid) => codecOf(oid, nameOf(oid)),
    oid: (name) => {
      const wanted = name.trim().replace(/\s+/g, " ").toUpperCase()
      // SQLite does nothing with the size of a type.
      return numbers.get(wanted) ?? numbers.get(wanted.replace(/\s*\([^()]*\)$/, "")) ?? null
    },
    operators: (oid) => operatorsOf(meaningOf(oid, nameOf(oid))),
    isOrdered: () => true,
    labels: () => null,
    output: (oid) => outputOf(oid, meaningOf(oid, nameOf(oid))),
    elementOid: () => null,
    nameOf: ({ typeOid }) => nameOf(typeOid),
    textUse: ({ typeOid }) => textUseOf(typeOid, nameOf(typeOid)),
    lockOf,
  }
}
