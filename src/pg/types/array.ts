import {
  type ArrayValue,
  type Codec,
  type DecodedValue,
  InvalidValueError,
  invalid,
} from "./codec.ts"

/**
 * A codec for the arrays of a type, of any dimension.
 *
 * @param delimiter What separates the elements: a comma, except for the arrays of `box`.
 */
export function arrayCodec(element: Codec, delimiter: string): Codec {
  const typeName = `${element.typeName}[]`
  return {
    typeName,
    kind: "array",
    decode(text) {
      const array = parseArray(text, delimiter)
      return array === null
        ? { kind: "unknown", text }
        : decodeList(array.items, array.bounds, element)
    },
    encode(input) {
      const array = parseArray(input, delimiter)
      if (array === null) {
        throw invalid(
          typeName,
          input,
          `Write it as {a${delimiter}b}, with double quotes around an element that holds spaces or punctuation.`,
        )
      }
      let position = 0
      const write = (node: ArrayNode): string => {
        if (node.kind === "list") {
          return `{${node.items.map(write).join(delimiter)}}`
        }
        position++
        if (node.kind === "null") {
          return "NULL"
        }
        try {
          return quoteElement(element.encode(node.text), delimiter)
        } catch (error) {
          if (error instanceof InvalidValueError) {
            throw new InvalidValueError(typeName, `Element ${position}: ${error.message}`)
          }
          throw error
        }
      }
      return (array.bounds === "" ? "" : `${array.bounds}=`) + write(array.items)
    },
  }
}

function decodeList(list: ArrayList, bounds: string, element: Codec): ArrayValue {
  const elements = list.items.map((node): DecodedValue | null => {
    if (node.kind === "list") {
      return decodeList(node, "", element)
    }
    return node.kind === "null" ? null : element.decode(node.text)
  })
  return { kind: "array", bounds, elements }
}

function quoteElement(text: string, delimiter: string): string {
  const plain =
    text !== "" &&
    !/[\s"\\{}]/.test(text) &&
    !text.includes(delimiter) &&
    text.toUpperCase() !== "NULL"
  return plain ? text : `"${text.replace(/["\\]/g, "\\$&")}"`
}

interface ArrayList {
  readonly kind: "list"
  readonly items: readonly ArrayNode[]
}

type ArrayNode = ArrayList | { readonly kind: "null" } | { readonly kind: "element"; text: string }

/** PostgreSQL has no array of more dimensions. */
const maxDimensions = 6

/** Reads the text of an array, by the rules of the server. Returns null when it is malformed. */
function parseArray(input: string, delimiter: string): { bounds: string; items: ArrayList } | null {
  const prefix = /^\s*((?:\[[+-]?\d+(?::[+-]?\d+)?\]\s*)+)=/.exec(input)
  const text = input.slice(prefix?.[0].length ?? 0)
  let at = 0

  const skipSpaces = () => {
    while (at < text.length && isSpace(text.charAt(at))) at++
  }

  /** Reads what follows an opening quote. */
  const quoted = (): ArrayNode | null => {
    let content = ""
    while (at < text.length) {
      const character = text.charAt(at++)
      if (character === '"') {
        return { kind: "element", text: content }
      }
      content += character === "\\" ? text.charAt(at++) : character
    }
    return null
  }

  const unquoted = (): ArrayNode | null => {
    let content = ""
    // Spaces are part of an element only when something follows them.
    let length = 0
    let escaped = false
    while (at < text.length) {
      const character = text.charAt(at)
      if (character === delimiter || character === "}") {
        break
      }
      if (character === '"' || character === "{") {
        return null
      }
      at++
      if (character === "\\") {
        escaped = true
        content += text.charAt(at++)
        length = content.length
      } else {
        content += character
        length = isSpace(character) ? length : content.length
      }
    }
    if (length === 0) {
      return null
    }
    const element = content.slice(0, length)
    return !escaped && element.toUpperCase() === "NULL"
      ? { kind: "null" }
      : { kind: "element", text: element }
  }

  /** Reads what follows an opening brace. */
  const list = (depth: number): ArrayList | null => {
    const items: ArrayNode[] = []
    skipSpaces()
    if (depth === 1 && text.charAt(at) === "}") {
      at++
      return { kind: "list", items }
    }
    while (depth <= maxDimensions) {
      skipSpaces()
      const first = text.charAt(at)
      let item: ArrayNode | null
      if (first === "{") {
        at++
        item = list(depth + 1)
      } else if (first === '"') {
        at++
        item = quoted()
      } else {
        item = unquoted()
      }
      if (item === null) {
        return null
      }
      items.push(item)
      skipSpaces()
      const next = text.charAt(at++)
      if (next === "}") {
        return { kind: "list", items }
      }
      if (next !== delimiter) {
        return null
      }
    }
    return null
  }

  skipSpaces()
  if (text.charAt(at++) !== "{") {
    return null
  }
  const items = list(1)
  skipSpaces()
  return items === null || at < text.length || shapeOf(items) === null
    ? null
    : { bounds: (prefix?.[1] ?? "").replace(/\s+/g, ""), items }
}

/** Describes the dimensions of a node, or returns null when inner lists have different ones. */
function shapeOf(node: ArrayNode): string | null {
  if (node.kind !== "list") {
    return ""
  }
  let shape: string | null = null
  for (const item of node.items) {
    const inner = shapeOf(item)
    if (inner === null || (shape !== null && inner !== shape)) {
      return null
    }
    shape = inner
  }
  return `${node.items.length} ${shape ?? ""}`
}

function isSpace(character: string): boolean {
  return " \t\n\r\v\f".includes(character)
}
