// Reads what the server answers to a statement: its columns, its rows, and what it did.
import type { Row } from "../../../core/index.ts"
import { PacketReader, ProtocolViolation } from "./bytes.ts"
import {
  answerKind,
  type ColumnPacket,
  type DonePacket,
  largestPacket,
  readColumn,
  readDone,
  readError,
  serverStatus,
} from "./packets.ts"
import { readBinaryRow, readTextRow } from "./values.ts"

/** What one statement gave, with its values as text. */
export interface TextResult {
  readonly columns: readonly ColumnPacket[]
  readonly rows: readonly Row[]
  readonly affectedRows: number
  readonly warnings: number
  readonly info: string
}

/** How the rows come: written by the server, or in the binary form of prepared statements. */
export type RowForm = "text" | "binary"

/** Reads the packets that answer one statement. */
export class AnswerReader {
  /** One for a statement, or several for a procedure. */
  readonly results: TextResult[] = []
  /** What the last end said, or null before the first one. */
  last: DonePacket | null = null
  readonly #form: RowForm
  readonly #hasExtendedTypes: boolean
  #columns: ColumnPacket[] = []
  #rows: Row[] = []
  /** How many columns are still to come, or null before the first packet of a result. */
  #columnsLeft: number | null = null

  /**
   * @param hasExtendedTypes what `hasExtendedTypes` of `packets.ts` gives for this server.
   * @param columns those of the rows, when the answer starts with rows. Otherwise, null.
   */
  constructor(form: RowForm, hasExtendedTypes: boolean, columns: readonly ColumnPacket[] | null) {
    this.#form = form
    this.#hasExtendedTypes = hasExtendedTypes
    if (columns !== null) {
      this.#columns = [...columns]
      this.#columnsLeft = 0
    }
  }

  /** Takes the next packet, and returns true for the last one. Throws the error of the server. */
  take(packet: Buffer): boolean {
    const reader = new PacketReader(packet)
    const kind = reader.peek()
    if (this.#columnsLeft !== null && this.#columnsLeft > 0) {
      this.#columns.push(readColumn(packet, this.#hasExtendedTypes))
      this.#columnsLeft = this.#columnsLeft - 1
      return false
    }
    if (kind === answerKind.error) {
      throw readError(packet)
    }
    const isFirst = this.#columnsLeft === null
    if (isFirst && kind === answerKind.file) {
      // We never said that we can, so a right server never asks.
      throw new ProtocolViolation(
        "The server asked for a file of this computer, and PostuiSQL never sends one.",
      )
    }
    // A row can start with the same byte as the end, but is then as long as a packet can be.
    const isEnd = isFirst
      ? kind === answerKind.ok
      : kind === answerKind.switch && packet.length < largestPacket
    if (isEnd) {
      return this.#end(readDone(packet))
    }
    if (isFirst) {
      this.#columnsLeft = reader.lengthEncoded()
    } else {
      const columns = this.#columns
      this.#rows.push(
        this.#form === "binary" ? readBinaryRow(reader, columns) : readTextRow(reader, columns),
      )
    }
    return false
  }

  #end(done: DonePacket): boolean {
    const { affectedRows, status, warnings, info } = done
    this.last = done
    this.results.push({ columns: this.#columns, rows: this.#rows, affectedRows, warnings, info })
    this.#columns = []
    this.#rows = []
    this.#columnsLeft = null
    return (status & serverStatus.moreResults) === 0
  }
}
