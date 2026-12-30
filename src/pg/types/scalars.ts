import { type Codec, InvalidValueError, invalid } from "./codec.ts"

/** The codec of `boolean`. It accepts the same words as the server. */
export const booleanCodec: Codec = {
  typeName: "boolean",
  kind: "boolean",
  decode: (text) =>
    text === "t" || text === "f"
      ? { kind: "boolean", value: text === "t" }
      : { kind: "unknown", text },
  encode(input) {
    const word = input.trim().toLowerCase()
    if (/^(?:t|tr|tru|true|y|ye|yes|on|1)$/.test(word)) {
      return "t"
    }
    if (/^(?:f|fa|fal|fals|false|n|no|of|off|0)$/.test(word)) {
      return "f"
    }
    throw invalid("boolean", input, "Write true or false.")
  },
}

/** A codec for text, and for the types whose values are only checked by the server. */
export function textCodec(typeName: string): Codec {
  return {
    typeName,
    kind: "text",
    decode: (text) => ({ kind: "text", text }),
    encode(input) {
      if (input.includes("\0")) {
        throw new InvalidValueError(
          typeName,
          `PostgreSQL cannot store the character U+0000 in ${typeName}. Remove it.`,
        )
      }
      return input
    },
  }
}

/** A codec for `json` and `jsonb`. The text is checked, and sent as it was typed. */
export function jsonCodec(typeName: string): Codec {
  return {
    typeName,
    kind: "json",
    decode: (text) => ({ kind: "json", text }),
    encode(input) {
      try {
        JSON.parse(input)
      } catch {
        throw invalid(typeName, input, 'Write JSON, such as {"a": 1}, with text in double quotes.')
      }
      return input
    },
  }
}

/** The codec of `uuid`. */
export const uuidCodec: Codec = {
  typeName: "uuid",
  kind: "uuid",
  decode: (text) => ({ kind: "uuid", text }),
  encode(input) {
    const text = input.trim().toLowerCase()
    const bare = text.startsWith("{") && text.endsWith("}") ? text.slice(1, -1) : text
    if (!/^[\da-f]{4}(?:-?[\da-f]{4}){7}$/.test(bare)) {
      throw invalid(
        "uuid",
        input,
        "Write 32 hexadecimal digits, such as a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11.",
      )
    }
    const digits = bare.replaceAll("-", "")
    return [
      digits.slice(0, 8),
      digits.slice(8, 12),
      digits.slice(12, 16),
      digits.slice(16, 20),
      digits.slice(20),
    ].join("-")
  },
}

/**
 * The codec of `bytea`, in hexadecimal. Text without `\x` is refused: the server would store its
 * characters, which is rarely what someone who typed `deadbeef` wants.
 */
export const byteaCodec: Codec = {
  typeName: "bytea",
  kind: "bytea",
  decode: (text) =>
    text.startsWith("\\x")
      ? { kind: "bytea", hex: text.slice(2), size: (text.length - 2) / 2 }
      : { kind: "unknown", text },
  encode(input) {
    const text = input.trim()
    const hex = text.slice(2).replace(/\s+/g, "").toLowerCase()
    if (text !== "" && (!/^\\x/i.test(text) || hex.length % 2 !== 0 || /[^\da-f]/.test(hex))) {
      throw invalid("bytea", input, "Write \\x and two hexadecimal digits per byte, as in \\x00ff.")
    }
    return `\\x${hex}`
  },
}

/** A codec for an enum type. Labels are compared exactly, as the server does. */
export function enumCodec(typeName: string, labels: readonly string[]): Codec {
  return {
    typeName,
    kind: "enum",
    decode: (text) => ({ kind: "enum", text }),
    encode(input) {
      if (!labels.includes(input)) {
        const listed = labels.slice(0, 10).join(", ")
        const help =
          labels.length === 0
            ? "This type has no labels."
            : `Choose one of: ${listed}${labels.length > 10 ? ", …" : "."}`
        throw invalid(typeName, input, help)
      }
      return input
    },
  }
}

/** A codec for a domain: the values of its base type. Its constraints are checked by the server. */
export function domainCodec(typeName: string, base: Codec): Codec {
  return {
    typeName,
    kind: base.kind,
    decode: (text) => base.decode(text),
    encode(input) {
      try {
        return base.encode(input)
      } catch (error) {
        if (error instanceof InvalidValueError) {
          throw new InvalidValueError(typeName, `${typeName}: ${error.message}`)
        }
        throw error
      }
    },
  }
}

/** The codec for a type that nobody described. The text goes through in both directions. */
export function unknownCodec(oid: number): Codec {
  return {
    typeName: `type ${oid}`,
    kind: "unknown",
    decode: (text) => ({ kind: "unknown", text }),
    encode: (input) => input,
  }
}
