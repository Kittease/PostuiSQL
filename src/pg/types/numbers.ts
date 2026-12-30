import { type Codec, InvalidValueError, invalid, shown } from "./codec.ts"

/** A codec for whole numbers between two limits. Digits are compared as text, never converted. */
export function integerCodec(typeName: string, min: string, max: string): Codec {
  return {
    typeName,
    kind: "number",
    decode: (text) => ({ kind: "number", text }),
    encode(input) {
      const match = /^([+-]?)0*(\d+)$/.exec(input.trim())
      if (match === null) {
        throw invalid(typeName, input, "Write a whole number, such as 42.")
      }
      const digits = match[2] ?? ""
      const negative = match[1] === "-" && digits !== "0"
      const limit = negative ? min.slice(1) : max
      if (digits.length > limit.length || (digits.length === limit.length && digits > limit)) {
        throw new InvalidValueError(
          typeName,
          `${shown(input)} is out of range for ${typeName}. It goes from ${min} to ${max}.`,
        )
      }
      return negative ? `-${digits}` : digits
    },
  }
}

/** The codec of `numeric`. Digits are never converted, so none is lost. */
export const numericCodec: Codec = {
  typeName: "numeric",
  kind: "number",
  decode: (text) => ({ kind: "number", text }),
  encode(input) {
    const number = readDecimal("numeric", input)
    // Unlike a float, a numeric has no negative zero.
    return number.negative && !number.zero ? `-${number.digits}` : number.digits
  },
}

/** A codec for floats, of single or double precision. */
export function floatCodec(typeName: string, single: boolean): Codec {
  return {
    typeName,
    kind: "number",
    decode: (text) => ({ kind: "number", text }),
    encode(input) {
      const number = readDecimal(typeName, input)
      if (number.finite) {
        const value = single ? Math.fround(Number(number.digits)) : Number(number.digits)
        if (!Number.isFinite(value) || (value === 0 && !number.zero)) {
          throw new InvalidValueError(
            typeName,
            `${shown(input)} is out of range for ${typeName}. Write a number that is ${value === 0 ? "further from" : "closer to"} zero.`,
          )
        }
      }
      return number.negative ? `-${number.digits}` : number.digits
    },
  }
}

interface Decimal {
  negative: boolean
  /** The number without its sign. */
  digits: string
  zero: boolean
  finite: boolean
}

function readDecimal(typeName: string, input: string): Decimal {
  const text = input.trim()
  if (/^nan$/i.test(text)) {
    return { negative: false, digits: "NaN", zero: false, finite: false }
  }
  if (/^[+-]?inf(?:inity)?$/i.test(text)) {
    return { negative: text.startsWith("-"), digits: "Infinity", zero: false, finite: false }
  }
  const match = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(text)
  const whole = match?.[2] ?? ""
  const fraction = match?.[3] ?? ""
  if (match === null || whole + fraction === "") {
    throw invalid(typeName, input, "Write a number, such as 12.5.")
  }
  const exponent = match[4] ?? ""
  return {
    negative: match[1] === "-",
    digits:
      whole.replace(/^0+(?=\d)/, "").padStart(1, "0") +
      (fraction === "" ? "" : `.${fraction}`) +
      (exponent === "" ? "" : `e${exponent}`),
    zero: !/[1-9]/.test(whole + fraction),
    finite: true,
  }
}
