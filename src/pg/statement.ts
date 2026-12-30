// Runs one statement with the extended protocol, which keeps the values out of the SQL.
import { RefusedError } from "../core/errors.ts"
import type { ResultSet, Value } from "../core/result.ts"
import type { Channel } from "./channel.ts"
import {
  encodeBind,
  encodeCopyFail,
  encodeDescribe,
  encodeExecute,
  encodeFlush,
  encodeParse,
  encodeSync,
} from "./protocol/encode.ts"
import type { BackendMessage } from "./protocol/messages.ts"
import { copyRefusal, ResultCollector } from "./results.ts"
import { InvalidValueError, type TypeRegistry } from "./types/index.ts"

/**
 * Runs a statement whose `$1`, `$2`... are bound to `params`, as `Connection.execute` describes.
 *
 * It takes one round trip without parameters and two with some: the server first tells their types,
 * so that `types` can check the values. Both are one exchange, hence one transaction. The statement
 * and the portal have no name, so there is nothing to drop afterwards.
 */
export async function executeStatement(
  channel: Channel,
  sql: string,
  params: readonly Value[],
  types: TypeRegistry,
): Promise<ResultSet> {
  const parse = encodeParse("", sql)
  // A `$1` without a value is caught too, and one inside a text only costs a round trip.
  const typed = params.length > 0 || /\$\d/.test(sql)
  const request = typed
    ? Buffer.concat([parse, encodeDescribe("statement", ""), encodeFlush()])
    : Buffer.concat([parse, encodeBind("", "", []), encodeDescribe("portal", ""), run()])
  const results = new ResultCollector()
  const values = typed ? new PendingValues(params, types) : null
  await channel.exchange(request, (message) => {
    results.add(message)
    if (message.type === "copyInResponse") {
      // The server ignored the Sync that followed Execute, since it was waiting for data.
      channel.write(Buffer.concat([encodeCopyFail(copyRefusal), encodeSync()]))
    }
    const answer = values?.answer(message, results) ?? null
    if (answer !== null) {
      channel.write(answer)
    }
    return message.type === "readyForQuery"
  })
  const [result] = results.finish()
  if (result === undefined) {
    throw new Error("The server did not say how the statement ended.")
  }
  return result
}

/** Reads all the rows, then ends the request. */
function run(): Buffer {
  return Buffer.concat([encodeExecute("", 0), encodeSync()])
}

/** The values of a statement, waiting for the server to tell the types of its parameters. */
class PendingValues {
  readonly #params: readonly Value[]
  readonly #types: TypeRegistry
  #typeOids: readonly number[] = []
  #sent = false

  constructor(params: readonly Value[], types: TypeRegistry) {
    this.#params = params
    this.#types = types
  }

  /**
   * What to send after this message, or null. After an error the server skips everything until a
   * Sync, and a value we refuse also needs one to end the request.
   */
  answer(message: BackendMessage, results: ResultCollector): Buffer | null {
    if (this.#sent) {
      return null
    }
    switch (message.type) {
      case "parameterDescription":
        this.#typeOids = message.typeOids
        return null
      case "rowDescription":
      case "noData":
        this.#sent = true
        try {
          const values = encodeValues(this.#params, this.#typeOids, this.#types)
          return Buffer.concat([encodeBind("", "", values), run()])
        } catch (error) {
          if (!(error instanceof RefusedError)) {
            throw error
          }
          results.refuse(error)
          return encodeSync()
        }
      case "errorResponse":
        this.#sent = true
        return encodeSync()
      default:
        return null
    }
  }
}

/** Checks the values against the types of the parameters. */
function encodeValues(
  params: readonly Value[],
  typeOids: readonly number[],
  types: TypeRegistry,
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

function encodeValue(value: string, oid: number, number: number, types: TypeRegistry): string {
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
