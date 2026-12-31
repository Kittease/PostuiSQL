// What the codecs of this folder share.
import { InvalidValueError } from "../../core/codec.ts"

export {
  type ArrayValue,
  type BooleanValue,
  type ByteaValue,
  type Codec,
  type DecodedValue,
  InvalidValueError,
  type TextValue,
  type ValueKind,
} from "../../core/codec.ts"

/** The error for an input that is not written as its type wants. `help` says how to write it. */
export function invalid(typeName: string, input: string, help: string): InvalidValueError {
  return new InvalidValueError(typeName, `${shown(input)} is not a valid ${typeName}. ${help}`)
}

/** Quotes an input for a message, on one line and cut when it is long. */
export function shown(input: string): string {
  return JSON.stringify(input.length > 40 ? `${input.slice(0, 40)}…` : input)
}
