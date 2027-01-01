// The messages a server sends, once decoded.
import type { TransactionState } from "../../core/connection.ts"
import type { PgErrorFields } from "../../core/errors.ts"
import type { Field, Row } from "../../core/result.ts"

/**
 * Everything an error or a notice can say; what the server left out is null. It is accepted as is
 * by the constructor of `PgError`, and it is a `Notice`.
 */
export interface ReportFields extends Required<PgErrorFields> {
  /** The severity in the language of the server, for display. `severity` is never translated. */
  readonly localizedSeverity: string | null
}

/** Whether the data of a COPY is text or binary. */
export type CopyFormat = "text" | "binary"

/** How the data of a COPY is written, as a whole and for each column. */
export interface CopyFormats {
  readonly format: CopyFormat
  readonly columnFormats: readonly CopyFormat[]
}

/** A message from the server. The names are those of the protocol documentation. */
export type BackendMessage =
  | { readonly type: "authenticationOk" }
  | { readonly type: "authenticationKerberosV5" }
  | { readonly type: "authenticationCleartextPassword" }
  | { readonly type: "authenticationMd5Password"; readonly salt: Buffer }
  | { readonly type: "authenticationGss" }
  | { readonly type: "authenticationGssContinue"; readonly data: Buffer }
  | { readonly type: "authenticationSspi" }
  | { readonly type: "authenticationSasl"; readonly mechanisms: readonly string[] }
  | { readonly type: "authenticationSaslContinue"; readonly data: Buffer }
  | { readonly type: "authenticationSaslFinal"; readonly data: Buffer }
  | { readonly type: "parameterStatus"; readonly name: string; readonly value: string }
  | { readonly type: "backendKeyData"; readonly processId: number; readonly secretKey: Buffer }
  | { readonly type: "readyForQuery"; readonly transactionState: TransactionState }
  | { readonly type: "rowDescription"; readonly fields: readonly Field[] }
  | { readonly type: "dataRow"; readonly row: Row }
  | { readonly type: "commandComplete"; readonly command: string }
  | { readonly type: "emptyQueryResponse" }
  | { readonly type: "errorResponse"; readonly fields: ReportFields }
  | { readonly type: "noticeResponse"; readonly fields: ReportFields }
  | { readonly type: "parseComplete" }
  | { readonly type: "bindComplete" }
  | { readonly type: "closeComplete" }
  | { readonly type: "noData" }
  | { readonly type: "portalSuspended" }
  | { readonly type: "parameterDescription"; readonly typeOids: readonly number[] }
  | {
      readonly type: "notificationResponse"
      readonly processId: number
      readonly channel: string
      readonly payload: string
    }
  | { readonly type: "copyInResponse"; readonly formats: CopyFormats }
  | { readonly type: "copyOutResponse"; readonly formats: CopyFormats }
  /** A part of the data of a COPY. PostgreSQL sends one for each row, its line break included. */
  | { readonly type: "copyData"; readonly data: Buffer }
  | { readonly type: "copyDone" }
  | { readonly type: "protocolError"; readonly error: ProtocolError }

/** Bytes from the server that are not a message we know. */
export class ProtocolError extends Error {
  /** The character that gives the type of the message. */
  readonly messageType: string
  /**
   * False when only this message is lost and the next ones can be read. True when nothing after
   * it can be: the connection must be closed.
   */
  readonly fatal: boolean

  constructor(messageType: string, fatal: boolean, message: string) {
    super(message)
    this.name = "ProtocolError"
    this.messageType = messageType
    this.fatal = fatal
  }
}
