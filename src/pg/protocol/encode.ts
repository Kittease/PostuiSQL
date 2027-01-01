// The messages a client sends, as bytes ready for the socket. Text is always written as UTF-8.
import { RefusedError } from "../../core/errors.ts"
import type { Value } from "../../core/result.ts"

/** What Describe and Close act on. The empty name is the unnamed statement or portal. */
export type PreparedObject = "statement" | "portal"

const protocolVersion = 196608 // 3.0
const sslRequestCode = 80877103
const cancelRequestCode = 80877102
/** The protocol counts parameters on 16 bits. */
const maxParameters = 65535

/**
 * Opens a session. The server needs at least `user`. Pass `client_encoding: "UTF8"` too: every
 * text of this module is read and written as UTF-8, whatever the encoding of the database.
 */
export function encodeStartup(parameters: Readonly<Record<string, string>>): Buffer {
  const parts = [int32(protocolVersion)]
  for (const [name, value] of Object.entries(parameters)) {
    parts.push(cstring(name), cstring(value))
  }
  parts.push(Buffer.from([0]))
  return untypedMessage(parts)
}

/**
 * Asks to encrypt the connection, before `encodeStartup`. The answer is one byte outside of any
 * message, `S` for yes or `N` for no, so read it before giving bytes to `BackendParser`.
 */
export function encodeSslRequest(): Buffer {
  return untypedMessage([int32(sslRequestCode)])
}

/**
 * Cancels the statement another connection is running, using the values of its `backendKeyData`.
 * It is the only message of a connection opened for it.
 */
export function encodeCancelRequest(processId: number, secretKey: Buffer): Buffer {
  return untypedMessage([int32(cancelRequestCode), int32(processId), secretKey])
}

/** Answers a request for a password, in clear text or already hashed for MD5. */
export function encodePassword(password: string): Buffer {
  return message("p", [cstring(password)])
}

/** Starts a SASL authentication with one of the mechanisms the server offered. */
export function encodeSaslInitialResponse(mechanism: string, data: Buffer): Buffer {
  return message("p", [cstring(mechanism), int32(data.length), data])
}

/** Continues a SASL authentication. */
export function encodeSaslResponse(data: Buffer): Buffer {
  return message("p", [data])
}

/** Runs one or more statements separated by semicolons with the simple protocol. */
export function encodeQuery(sql: string): Buffer {
  return message("Q", [cstring(sql)])
}

/**
 * Prepares one statement. `parameterTypes` holds the type OIDs of the first parameters; the
 * server infers those that are 0 or left out.
 */
export function encodeParse(
  statement: string,
  sql: string,
  parameterTypes: readonly number[] = [],
): Buffer {
  checkParameterCount(parameterTypes.length)
  const parts = [cstring(statement), cstring(sql), uint16(parameterTypes.length)]
  for (const oid of parameterTypes) {
    parts.push(uint32(oid))
  }
  return message("P", parts)
}

/** Creates a portal: a prepared statement with its values. They travel as text both ways. */
export function encodeBind(portal: string, statement: string, values: readonly Value[]): Buffer {
  checkParameterCount(values.length)
  // No format code means that every value is text.
  const parts = [cstring(portal), cstring(statement), uint16(0), uint16(values.length)]
  for (const value of values) {
    if (value === null) {
      parts.push(int32(-1))
    } else {
      const bytes = Buffer.from(value, "utf8")
      parts.push(int32(bytes.length), bytes)
    }
  }
  parts.push(uint16(0))
  return message("B", parts)
}

/** Asks for the fields of a statement or a portal, and the parameters of a statement. */
export function encodeDescribe(object: PreparedObject, name: string): Buffer {
  return message("D", [objectCode(object), cstring(name)])
}

/** Reads the next rows of a portal: at most `maxRows`, or all of them when it is 0. */
export function encodeExecute(portal: string, maxRows: number): Buffer {
  return message("E", [cstring(portal), int32(maxRows)])
}

/** Drops a statement or a portal. Closing one that does not exist is not an error. */
export function encodeClose(object: PreparedObject, name: string): Buffer {
  return message("C", [objectCode(object), cstring(name)])
}

/** Ends a series of extended-protocol messages; the server answers `readyForQuery`. */
export function encodeSync(): Buffer {
  return message("S", [])
}

/** Asks the server to send the answers it holds back until the next Sync. */
export function encodeFlush(): Buffer {
  return message("H", [])
}

/** A part of the data of a COPY, after `copyInResponse`. The data can be cut anywhere. */
export function encodeCopyData(data: Buffer): Buffer {
  return message("d", [data])
}

/** Says that all the data of a COPY was sent. */
export function encodeCopyDone(): Buffer {
  return message("c", [])
}

/**
 * Gives up a COPY that waits for data, after `copyInResponse` or a part of the data. The COPY then
 * fails with an error that quotes `reason`, and adds nothing.
 */
export function encodeCopyFail(reason: string): Buffer {
  return message("f", [cstring(reason)])
}

/** Ends the session. */
export function encodeTerminate(): Buffer {
  return message("X", [])
}

/** A message is its type, then its length, which counts itself but not the type. */
function message(type: string, body: Buffer[]): Buffer {
  return Buffer.concat([Buffer.from(type, "latin1"), untypedMessage(body)])
}

/** The messages that open a connection have no type, only a length. */
function untypedMessage(body: Buffer[]): Buffer {
  let length = 4
  for (const part of body) {
    length += part.length
  }
  return Buffer.concat([int32(length), ...body])
}

function objectCode(object: PreparedObject): Buffer {
  return Buffer.from(object === "statement" ? "S" : "P", "latin1")
}

/**
 * A text ended by a zero byte. One inside the text would end it early and turn what follows into
 * something else, such as another startup parameter.
 */
function cstring(text: string): Buffer {
  if (text.includes("\0")) {
    throw new RefusedError(
      "The text contains a null character, which PostgreSQL does not accept. Remove it and try again.",
    )
  }
  return Buffer.from(`${text}\0`, "utf8")
}

function checkParameterCount(count: number): void {
  if (count > maxParameters) {
    throw new RefusedError(
      `A statement can have at most ${maxParameters} parameters, not ${count}. Split it into several statements.`,
    )
  }
}

function int32(value: number): Buffer {
  const bytes = Buffer.alloc(4)
  bytes.writeInt32BE(value, 0)
  return bytes
}

function uint32(value: number): Buffer {
  const bytes = Buffer.alloc(4)
  bytes.writeUInt32BE(value, 0)
  return bytes
}

function uint16(value: number): Buffer {
  const bytes = Buffer.alloc(2)
  bytes.writeUInt16BE(value, 0)
  return bytes
}
