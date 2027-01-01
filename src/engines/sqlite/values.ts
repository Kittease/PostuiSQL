// The values of SQLite. Each cell has a class of its own (integer, real, text, blob), whatever its
// column declares, while the rest of the program only knows texts. Here is how a class becomes a
// text, and how a text and the type of its column give the class back.
import type { Value } from "../../core/result.ts"

/** What a cell holds, apart from NULL. */
export type StorageClass = "integer" | "real" | "text" | "blob"

/**
 * The numbers of the types of SQLite, which has none: these are ours. `any` is a column without a
 * type, and what is not known. Another declared type has the number of its affinity plus a multiple
 * of `declaredStep`, and `heldOtherwise` can be added to both.
 */
export const typeNumbers = { any: 0, integer: 1, real: 2, text: 3, blob: 4, numeric: 5 } as const

/**
 * Added to the type of a column that holds a value whose class is not the one that its text gives
 * back: the text `42` in a column without a type, or bytes in one of text.
 */
export const heldOtherwise = 8

/** Between two declared types. */
export const declaredStep = 16

/** The type without what the column holds: what its table declares. */
export function declaredOf(typeOid: number): number {
  return typeOid & heldOtherwise ? typeOid - heldOtherwise : typeOid
}

/** The number of the affinity of a type, among `typeNumbers`. */
export function affinityOf(typeOid: number): number {
  return typeOid % heldOtherwise
}

/**
 * The affinity that SQLite finds in a declared type, by its own rules
 * (https://sqlite.org/datatype3.html#determination_of_column_affinity).
 */
export function affinityOfName(declared: string): number {
  const name = declared.toUpperCase()
  if (name === "" || name === "ANY") {
    // In a STRICT table, ANY converts nothing. In another one, it makes an integer of 3.0.
    return typeNumbers.any
  }
  if (name.includes("INT")) {
    return typeNumbers.integer
  }
  if (/CHAR|CLOB|TEXT/.test(name)) {
    return typeNumbers.text
  }
  if (name.includes("BLOB")) {
    return typeNumbers.blob
  }
  return /REAL|FLOA|DOUB/.test(name) ? typeNumbers.real : typeNumbers.numeric
}

const smallestInteger = -(2n ** 63n)
const largestInteger = 2n ** 63n - 1n

/** Whether an integer fits in the 64 bits of SQLite, which makes a real of a larger one. */
export function fitsInteger(value: bigint): boolean {
  return value >= smallestInteger && value <= largestInteger
}

/** A real number as a text, which never looks like an integer. */
export function realText(value: number): string {
  if (Object.is(value, -0)) {
    return "-0.0"
  }
  const text = String(value)
  return /^-?\d+$/.test(text) ? `${text}.0` : text
}

/** A value of SQLite in the text form that every engine gives. */
export function textOf(value: unknown): Value {
  if (value === null || value === undefined) {
    return null
  }
  if (value instanceof Uint8Array) {
    return `\\x${Buffer.from(value).toString("hex")}`
  }
  // Integers are read as bigint, so a number is a real one, even without decimals.
  return typeof value === "number" ? realText(value) : String(value)
}

/** Whether a text is what `textOf` writes for some bytes. */
export function isBytes(text: string): boolean {
  return text.startsWith("\\x") && /^\\x(?:[\da-f]{2})*$/.test(text)
}

/** The class whose values `textOf` writes like that, or `text` when it is no other one. */
function lookOf(text: string): StorageClass {
  // Most texts end here, without a regular expression.
  if (!/^[-\d\\I]/.test(text)) {
    return "text"
  }
  if (isBytes(text)) {
    return "blob"
  }
  if (/^(?:0|-?[1-9]\d{0,18})$/.test(text)) {
    return fitsInteger(BigInt(text)) ? "integer" : "text"
  }
  const isReal =
    /^-?\d+(?:\.\d+)?(?:e[+-]\d+)?$/.test(text) || text === "Infinity" || text === "-Infinity"
  return isReal && realText(Number(text)) === text ? "real" : "text"
}

/** The class of the value that a text stands for in a column of that type. */
export function classOf(text: string, typeOid: number): StorageClass {
  const affinity = affinityOf(typeOid)
  const isOtherwise = declaredOf(typeOid) !== typeOid
  if (affinity === typeNumbers.text) {
    return isOtherwise && isBytes(text) ? "blob" : "text"
  }
  const look = lookOf(text)
  const converts = affinity !== typeNumbers.any && affinity !== typeNumbers.blob
  // A column that converts its values never holds a number as text. `Infinity` is none to SQLite.
  if (isOtherwise && !(converts && /^-?\d/.test(text))) {
    return "text"
  }
  return look === "integer" && affinity === typeNumbers.real ? "real" : look
}

/** What `node:sqlite` binds. */
export type BoundValue = null | bigint | number | string | Uint8Array

/** The value that a text stands for in a column of that type. */
export function boundValue(value: Value, typeOid: number): BoundValue {
  if (value === null) {
    return null
  }
  switch (classOf(value, typeOid)) {
    case "integer":
      return BigInt(value)
    case "real":
      return Number(value)
    case "blob":
      return new Uint8Array(Buffer.from(value.slice(2), "hex"))
    default:
      return value
  }
}

/** Finds what the cells of a column hold, which SQLite does not say. */
export class HeldClasses {
  readonly #typeOid: number
  readonly #isComputed: boolean
  #hasIntegers = false
  #hasReals = false
  #hasTexts = false
  #hasBlobs = false
  #isOtherwise = false

  /** @param declared the type that the table declares. Null for none, and for what is computed. */
  constructor(declared: string | null, isComputed: boolean) {
    this.#typeOid = affinityOfName(declared ?? "")
    this.#isComputed = isComputed
  }

  /** Takes a value as SQLite gave it, with its text. */
  add(value: unknown, text: Value): void {
    if (text === null) {
      return
    }
    if (typeof value === "string") {
      this.#hasTexts = true
      this.#isOtherwise ||= classOf(text, this.#typeOid) !== "text"
    } else if (typeof value === "bigint") {
      this.#hasIntegers = true
    } else if (typeof value === "number") {
      this.#hasReals = true
    } else {
      this.#hasBlobs = true
      this.#isOtherwise ||= this.#typeOid === typeNumbers.text
    }
  }

  /**
   * What to add to the number of the declared type: `heldOtherwise` or 0. For a computed column,
   * which declares none, the type of its values comes with it when they all have the same.
   */
  get held(): number {
    const hasNumbers = this.#hasIntegers || this.#hasReals
    if (this.#isComputed) {
      if (hasNumbers && !this.#hasTexts && !this.#hasBlobs) {
        return !this.#hasReals
          ? typeNumbers.integer
          : this.#hasIntegers
            ? typeNumbers.numeric
            : typeNumbers.real
      }
      if (this.#hasTexts && !hasNumbers && !this.#hasBlobs) {
        return typeNumbers.text
      }
      if (this.#hasBlobs && !hasNumbers && !this.#hasTexts) {
        return typeNumbers.blob
      }
    }
    return this.#isOtherwise ? heldOtherwise : 0
  }
}
