/** What a value is, whatever its exact type. `unknown` is text that no codec could read. */
export type ValueKind =
  | "boolean"
  | "number"
  | "text"
  | "json"
  | "date"
  | "time"
  | "timestamp"
  | "interval"
  | "uuid"
  | "enum"
  | "bytea"
  | "array"
  | "unknown"

/**
 * A value kept as the server wrote it. A number stays text so that a bigint or a numeric keeps
 * every digit, and JSON is not parsed for the same reason.
 */
export interface TextValue {
  readonly kind: Exclude<ValueKind, "boolean" | "bytea" | "array">
  readonly text: string
}

/** A boolean. */
export interface BooleanValue {
  readonly kind: "boolean"
  readonly value: boolean
}

/** Binary data. */
export interface ByteaValue {
  readonly kind: "bytea"
  /** Two digits per byte, without the `\x` prefix. */
  readonly hex: string
  /** In bytes. */
  readonly size: number
}

/** An array, or one of the inner lists of an array with several dimensions. */
export interface ArrayValue {
  readonly kind: "array"
  /** The bounds when they do not start at 1, such as `[0:1]`; otherwise empty. */
  readonly bounds: string
  /** NULL elements are null. */
  readonly elements: readonly (DecodedValue | null)[]
}

/** A value ready to be drawn. */
export type DecodedValue = TextValue | BooleanValue | ByteaValue | ArrayValue

/** Reads and writes the values of one type in text format. NULL has no type: handle it before. */
export interface Codec {
  /** The type as shown to the user, such as `integer`. */
  readonly typeName: string
  /** What `decode` returns, unless the text of the server is not what the type should look like. */
  readonly kind: ValueKind
  /** Reads what the server sent. Never throws: text it cannot read comes back as `unknown`. */
  decode(text: string): DecodedValue
  /**
   * Turns what a user typed into the text of a parameter, written like the server does when that
   * is cheap (`true` gives `t`, `007` gives `7`). Throws an `InvalidValueError`.
   */
  encode(input: string): string
}

/** What the user typed is not a value of the type. The message is a sentence to show. */
export class InvalidValueError extends Error {
  readonly typeName: string

  constructor(typeName: string, message: string) {
    super(message)
    this.name = "InvalidValueError"
    this.typeName = typeName
  }
}

/** The error for an input that is not written as its type wants. `help` says how to write it. */
export function invalid(typeName: string, input: string, help: string): InvalidValueError {
  return new InvalidValueError(typeName, `${shown(input)} is not a valid ${typeName}. ${help}`)
}

/** Quotes an input for a message, on one line and cut when it is long. */
export function shown(input: string): string {
  return JSON.stringify(input.length > 40 ? `${input.slice(0, 40)}…` : input)
}
