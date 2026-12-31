import { RefusedError } from "../core/errors.ts"
import type { Value } from "../core/result.ts"
import type { BackendMessage } from "./protocol/messages.ts"
import { type CodecRegistry, InvalidValueError } from "./types/index.ts"

/**
 * The values of a statement, waiting for the server to tell the types of its parameters. The
 * request starts with a Parse, a Describe of the statement and a Flush.
 */
export class PendingValues {
  readonly #params: readonly Value[]
  readonly #types: CodecRegistry
  #typeOids: readonly number[] = []
  #ready = false

  constructor(params: readonly Value[], types: CodecRegistry) {
    this.#params = params
    this.#types = types
  }

  /** Whether a statement needs its types first, rather than a Bind right away. */
  static needed(sql: string, params: readonly Value[]): boolean {
    // A `$1` without a value is caught too, and one inside a text only costs a round trip.
    return params.length > 0 || /\$\d/.test(sql)
  }

  /**
   * The values to bind, once, when `message` ends the description of the statement; null for any
   * other message. Throws a `RefusedError` when a value is missing, left over or not of its type.
   */
  take(message: BackendMessage): readonly Value[] | null {
    if (this.#ready) {
      return null
    }
    switch (message.type) {
      case "parameterDescription":
        this.#typeOids = message.typeOids
        return null
      case "rowDescription":
      case "noData":
        this.#ready = true
        return encodeValues(this.#params, this.#typeOids, this.#types)
      default:
        return null
    }
  }
}

/** Checks the values against the types of the parameters. */
function encodeValues(
  params: readonly Value[],
  typeOids: readonly number[],
  types: CodecRegistry,
): Value[] {
  if (params.length !== typeOids.length) {
    throw new RefusedError(
      `The statement needs ${count(typeOids.length)}, not ${params.length}. Give one value for each of $1, $2 and so on.`,
    )
  }
  const values: Value[] = []
  for (const [index, oid] of typeOids.entries()) {
    const value = params[index] ?? null
    values.push(value === null ? null : encodeValue(value, oid, index + 1, types))
  }
  return values
}

function encodeValue(value: string, oid: number, number: number, types: CodecRegistry): string {
  try {
    return types.codec(oid).encode(value)
  } catch (error) {
    if (error instanceof InvalidValueError) {
      throw new RefusedError(`$${number}: ${error.message}`)
    }
    throw error
  }
}

function count(values: number): string {
  return values === 1 ? "1 value" : `${values} values`
}
