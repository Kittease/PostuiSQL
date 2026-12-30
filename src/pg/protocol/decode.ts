// Turns the body of one complete message into a `BackendMessage`.
import type { TransactionState } from "../../core/connection.ts"
import type { Field, Value } from "../../core/result.ts"
import {
  type BackendMessage,
  type CopyFormat,
  type CopyFormats,
  ProtocolError,
  type ReportFields,
} from "./messages.ts"

/**
 * Decodes the message of the given type. Nothing in the result points into `body`. Throws a
 * `ProtocolError` that is not fatal when the type is unknown or the body is not what it should be.
 */
export function decodeMessage(type: string, body: Buffer): BackendMessage {
  const reader = new Reader(type, body)
  const message = readMessage(type, reader)
  reader.expectEnd()
  return message
}

function readMessage(type: string, reader: Reader): BackendMessage {
  switch (type) {
    case "D":
      return { type: "dataRow", row: readRow(reader) }
    case "T":
      return { type: "rowDescription", fields: readFields(reader) }
    case "C":
      return { type: "commandComplete", command: reader.cstring() }
    case "Z":
      return { type: "readyForQuery", transactionState: readTransactionState(reader) }
    case "E":
      return { type: "errorResponse", fields: readReport(reader) }
    case "N":
      return { type: "noticeResponse", fields: readReport(reader) }
    case "1":
      return { type: "parseComplete" }
    case "2":
      return { type: "bindComplete" }
    case "3":
      return { type: "closeComplete" }
    case "n":
      return { type: "noData" }
    case "s":
      return { type: "portalSuspended" }
    case "I":
      return { type: "emptyQueryResponse" }
    case "t":
      return { type: "parameterDescription", typeOids: readTypeOids(reader) }
    case "S":
      return { type: "parameterStatus", name: reader.cstring(), value: reader.cstring() }
    case "K":
      // The key is 4 bytes in protocol 3.0 and can be longer in later ones.
      return { type: "backendKeyData", processId: reader.int32(), secretKey: reader.rest() }
    case "A":
      return {
        type: "notificationResponse",
        processId: reader.int32(),
        channel: reader.cstring(),
        payload: reader.cstring(),
      }
    case "G":
      return { type: "copyInResponse", formats: readCopyFormats(reader) }
    case "H":
      return { type: "copyOutResponse", formats: readCopyFormats(reader) }
    case "d":
      reader.skipRest()
      return { type: "copyData" }
    case "c":
      return { type: "copyDone" }
    case "R":
      return readAuthentication(reader)
    default:
      throw new ProtocolError(
        type,
        false,
        `The server sent a message of type ${JSON.stringify(type)}, which PostuiSQL does not support.`,
      )
  }
}

function readAuthentication(reader: Reader): BackendMessage {
  const method = reader.int32()
  switch (method) {
    case 0:
      return { type: "authenticationOk" }
    case 2:
      return { type: "authenticationKerberosV5" }
    case 3:
      return { type: "authenticationCleartextPassword" }
    case 5:
      return { type: "authenticationMd5Password", salt: reader.bytes(4) }
    case 7:
      return { type: "authenticationGss" }
    case 8:
      return { type: "authenticationGssContinue", data: reader.rest() }
    case 9:
      return { type: "authenticationSspi" }
    case 10:
      return { type: "authenticationSasl", mechanisms: readMechanisms(reader) }
    case 11:
      return { type: "authenticationSaslContinue", data: reader.rest() }
    case 12:
      return { type: "authenticationSaslFinal", data: reader.rest() }
    default:
      throw new ProtocolError(
        "R",
        false,
        `The server asks for authentication method ${method}, which PostuiSQL does not support.`,
      )
  }
}

/** The list ends with an empty name. */
function readMechanisms(reader: Reader): string[] {
  const mechanisms: string[] = []
  for (let name = reader.cstring(); name !== ""; name = reader.cstring()) {
    mechanisms.push(name)
  }
  return mechanisms
}

function readRow(reader: Reader): Value[] {
  const count = reader.uint16()
  const row: Value[] = []
  for (let index = 0; index < count; index++) {
    const length = reader.int32()
    row.push(length === -1 ? null : reader.text(length))
  }
  return row
}

function readFields(reader: Reader): Field[] {
  const count = reader.uint16()
  const fields: Field[] = []
  for (let index = 0; index < count; index++) {
    const name = reader.cstring()
    const tableOid = reader.uint32()
    const columnNumber = reader.int16()
    const typeOid = reader.uint32()
    reader.int16() // The size of the type, which its OID already tells.
    const typeModifier = reader.int32()
    reader.int16() // The format, which is text because `encodeBind` asks for it.
    fields.push({ name, typeOid, typeModifier, tableOid, columnNumber })
  }
  return fields
}

function readTypeOids(reader: Reader): number[] {
  const count = reader.uint16()
  const oids: number[] = []
  for (let index = 0; index < count; index++) {
    oids.push(reader.uint32())
  }
  return oids
}

function readTransactionState(reader: Reader): TransactionState {
  const code = reader.character()
  switch (code) {
    case "I":
      return "idle"
    case "T":
      return "in-transaction"
    case "E":
      return "failed"
    default:
      return reader.fail()
  }
}

function readCopyFormats(reader: Reader): CopyFormats {
  const format = copyFormat(reader.uint8(), reader)
  const count = reader.uint16()
  const columnFormats: CopyFormat[] = []
  for (let index = 0; index < count; index++) {
    columnFormats.push(copyFormat(reader.uint16(), reader))
  }
  return { format, columnFormats }
}

function copyFormat(code: number, reader: Reader): CopyFormat {
  if (code > 1) {
    return reader.fail()
  }
  return code === 0 ? "text" : "binary"
}

/** Reads fields made of a one-character code and a text, up to a zero byte. */
function readReport(reader: Reader): ReportFields {
  const texts = new Map<string, string>()
  for (let code = reader.character(); code !== "\0"; code = reader.character()) {
    texts.set(code, reader.cstring())
  }
  const text = (code: string): string | null => texts.get(code) ?? null
  const localizedSeverity = text("S")
  return {
    // Servers send V since 9.6; some poolers only send S.
    severity: text("V") ?? localizedSeverity ?? "ERROR",
    localizedSeverity,
    code: text("C") ?? "",
    message: text("M") ?? "",
    detail: text("D"),
    hint: text("H"),
    position: toNumber(text("P")),
    internalPosition: toNumber(text("p")),
    internalQuery: text("q"),
    where: text("W"),
    schema: text("s"),
    table: text("t"),
    column: text("c"),
    dataType: text("d"),
    constraint: text("n"),
    file: text("F"),
    line: toNumber(text("L")),
    routine: text("R"),
  }
}

function toNumber(text: string | null): number | null {
  return text !== null && /^\d+$/.test(text) ? Number(text) : null
}

/** Reads the parts of a body in order, and refuses to go past its end. */
class Reader {
  readonly #type: string
  readonly #body: Buffer
  #at = 0

  constructor(type: string, body: Buffer) {
    this.#type = type
    this.#body = body
  }

  uint8(): number {
    return this.#body.readUInt8(this.#advance(1))
  }

  int16(): number {
    return this.#body.readInt16BE(this.#advance(2))
  }

  uint16(): number {
    return this.#body.readUInt16BE(this.#advance(2))
  }

  int32(): number {
    return this.#body.readInt32BE(this.#advance(4))
  }

  uint32(): number {
    return this.#body.readUInt32BE(this.#advance(4))
  }

  /** One byte, as the character with that code. */
  character(): string {
    return String.fromCharCode(this.uint8())
  }

  text(length: number): string {
    const start = this.#advance(length)
    return this.#body.toString("utf8", start, start + length)
  }

  /** A text that ends with a zero byte. */
  cstring(): string {
    const end = this.#body.indexOf(0, this.#at)
    if (end === -1) {
      return this.fail()
    }
    const text = this.text(end - this.#at)
    this.#at = end + 1
    return text
  }

  /** A copy of the next bytes. */
  bytes(length: number): Buffer {
    const start = this.#advance(length)
    return Buffer.from(this.#body.subarray(start, start + length))
  }

  /** A copy of all the bytes left. */
  rest(): Buffer {
    return this.bytes(this.#body.length - this.#at)
  }

  skipRest(): void {
    this.#at = this.#body.length
  }

  expectEnd(): void {
    if (this.#at !== this.#body.length) {
      this.fail()
    }
  }

  fail(): never {
    throw new ProtocolError(
      this.#type,
      false,
      `The server sent a message of type ${JSON.stringify(this.#type)} that PostuiSQL cannot read.`,
    )
  }

  /** Moves past `length` bytes and returns where they start. */
  #advance(length: number): number {
    const start = this.#at
    if (length < 0 || start + length > this.#body.length) {
      return this.fail()
    }
    this.#at = start + length
    return start
  }
}
