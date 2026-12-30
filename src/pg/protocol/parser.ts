import { decodeMessage } from "./decode.ts"
import { type BackendMessage, ProtocolError } from "./messages.ts"

/** The type of a message and its length. */
const headerLength = 5
/**
 * PostgreSQL never builds a message of 1 GB. A greater length comes from something else: the
 * letters of an HTTP answer, for example, read as a number.
 */
const maxLength = 0x40000000

/**
 * Finds the messages of a server in the bytes it sends, however they are cut into chunks.
 *
 * It starts after the answer to `encodeSslRequest`, which is not a message.
 */
export class BackendParser {
  /** The bytes received that are not decoded yet: always less than `#needed`. */
  #chunks: Buffer[] = []
  #available = 0
  /** How many bytes it takes to go further. Joining chunks only then keeps big messages fast. */
  #needed = headerLength
  #broken = false

  /**
   * Returns the messages that `chunk` completes, in order.
   *
   * It does not throw: bytes that make no sense become a `protocolError` in their place. When that
   * error is fatal it is the last message, and all later chunks are ignored.
   */
  push(chunk: Buffer): BackendMessage[] {
    const messages: BackendMessage[] = []
    if (this.#broken) {
      return messages
    }
    this.#chunks.push(chunk)
    this.#available += chunk.length
    if (this.#available < this.#needed) {
      return messages
    }

    const bytes = this.#chunks.length === 1 ? chunk : Buffer.concat(this.#chunks)
    let at = 0
    this.#needed = headerLength
    while (bytes.length - at >= headerLength) {
      const type = String.fromCharCode(bytes.readUInt8(at))
      // The length counts itself but not the type.
      const length = bytes.readUInt32BE(at + 1)
      if (length < 4 || length > maxLength) {
        this.#broken = true
        this.#chunks = []
        messages.push({ type: "protocolError", error: notPostgres(type) })
        return messages
      }
      const end = at + 1 + length
      if (end > bytes.length) {
        this.#needed = 1 + length
        break
      }
      messages.push(decode(type, bytes.subarray(at + headerLength, end)))
      at = end
    }
    this.#chunks = at === bytes.length ? [] : [bytes.subarray(at)]
    this.#available = bytes.length - at
    return messages
  }
}

function decode(type: string, body: Buffer): BackendMessage {
  try {
    return decodeMessage(type, body)
  } catch (error) {
    if (error instanceof ProtocolError) {
      return { type: "protocolError", error }
    }
    throw error
  }
}

function notPostgres(type: string): ProtocolError {
  return new ProtocolError(
    type,
    true,
    "The server sent something that is not the PostgreSQL protocol. Check the host and the port.",
  )
}
