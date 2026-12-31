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
import { copyRefusal, ResultCollector } from "./results.ts"
import type { CodecRegistry } from "./types/index.ts"
import { PendingValues } from "./values.ts"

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
  types: CodecRegistry,
): Promise<ResultSet> {
  const parse = encodeParse("", sql)
  const values = PendingValues.needed(sql, params) ? new PendingValues(params, types) : null
  const request =
    values === null
      ? Buffer.concat([parse, encodeBind("", "", []), encodeDescribe("portal", ""), run()])
      : Buffer.concat([parse, encodeDescribe("statement", ""), encodeFlush()])
  const results = new ResultCollector()
  /** Whether the Sync that ends the request was sent. */
  let ended = values === null
  const end = (bytes: Buffer) => {
    ended = true
    channel.write(bytes)
  }
  await channel.exchange(request, (message) => {
    results.add(message)
    if (message.type === "copyInResponse") {
      // The server ignored the Sync that followed Execute, since it was waiting for data.
      channel.write(Buffer.concat([encodeCopyFail(copyRefusal), encodeSync()]))
    }
    if (!ended) {
      if (message.type === "errorResponse") {
        // The server now skips everything until a Sync.
        end(encodeSync())
        return false
      }
      try {
        const checked = values?.take(message) ?? null
        if (checked !== null) {
          end(Buffer.concat([encodeBind("", "", checked), run()]))
        }
      } catch (error) {
        if (!(error instanceof RefusedError)) {
          throw error
        }
        results.refuse(error)
        end(encodeSync())
      }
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
