// What can be put in a cell while it is edited: which values are listed for a column, which of them
// match what is typed, and the one that would be accepted.
import {
  type CatalogSnapshot,
  type Column,
  type TypeDefinition,
  visible,
} from "../../core/index.ts"
import {
  maxReferencedRows,
  type Reference,
  type ReferencedRow,
  referenceOf,
} from "../../db/referenced-rows.ts"
import type { Codec } from "../../pg/types/index.ts"
import { wrapIndex } from "../actions.ts"
import type { CellTarget } from "./target.ts"

/**
 * What accepting a suggestion does: put its text in the cell, or NULL, or the default.
 * `now` is a text too, which the server replaces by the time.
 */
export type CellSuggestionKind = "value" | "now" | "null" | "default"

/** Something that can be put in the cell. */
export interface CellSuggestion {
  readonly kind: CellSuggestionKind
  /** What is shown, and what the typed text is compared with. */
  readonly label: string
  /** The text it puts in the cell. Empty for NULL and the default. */
  readonly text: string
  /** More about it, or an empty text. */
  readonly detail: string
}

/** The labels of the enum a type is, itself or through domains, or null when it is none. */
function enumLabels(typeOid: number, types: readonly TypeDefinition[]): readonly string[] | null {
  const type = types.find(({ oid }) => oid === typeOid)
  return type?.kind === "enum"
    ? type.labels
    : type?.kind === "domain"
      ? enumLabels(type.baseOid, types)
      : null
}

function suggestionOf(text: string): CellSuggestion {
  return { kind: "value", label: text, text, detail: "" }
}

/** The values a column can only have, when its type says so. */
function choicesOf(column: Column, codec: Codec, types: readonly TypeDefinition[]) {
  return codec.kind === "boolean"
    ? [suggestionOf("true"), suggestionOf("false")]
    : (enumLabels(column.typeOid, types) ?? []).map(suggestionOf)
}

/** What stands for a value without being one. */
function wordsOf(column: Column, codec: Codec): CellSuggestion[] {
  const words: CellSuggestion[] = []
  if (codec.kind === "timestamp") {
    // The server reads `now` as the time of the transaction, as the function gives it.
    words.push({ kind: "now", label: "now()", text: "now", detail: "when it is applied" })
  }
  if (column.nullable) {
    words.push({ kind: "null", label: "NULL", text: "", detail: "" })
  }
  if (column.defaultValue !== null || column.identity !== null) {
    const detail = column.defaultValue ?? "the next number"
    words.push({ kind: "default", label: "DEFAULT", text: "", detail })
  }
  return words
}

/** Whether what is typed can be queued as it is. */
function isValue(text: string, codec: Codec): boolean {
  try {
    codec.encode(text)
    return true
  } catch {
    return false
  }
}

/** The list of what can be put in the cell being edited. */
export class CellSuggestions {
  /** Those that match what is typed, the best first. */
  items: readonly CellSuggestion[] = []
  /** The index of the one that would be accepted, or -1: the cell then keeps what is typed. */
  highlighted = -1
  /** What the column points to, when its rows are suggested. */
  readonly reference: Reference | null
  /** Whether the rows of the reference are being read. */
  searching = false
  /** Why the rows were not looked for, as a sentence, or null when they were. */
  notice: string | null = null
  /** Whether reading the rows failed: it is not tried again in this cell. */
  failed = false
  private readonly codec: Codec
  private readonly choices: readonly CellSuggestion[]
  private readonly words: readonly CellSuggestion[]
  private rows: readonly ReferencedRow[] = []
  /** The text the rows were read for. */
  private rowsFor: string | null = null
  /** The text of the cell since it was modified, or null before. */
  private typed: string | null = null
  private stopSearch: (() => void) | null = null

  constructor(target: CellTarget, snapshot: CatalogSnapshot, types: readonly TypeDefinition[]) {
    const { column, codec, relation } = target
    this.codec = codec
    this.reference = referenceOf(relation, column.name, snapshot, types)
    // The rows that exist say more than the labels of the type.
    this.choices = this.reference === null ? choicesOf(column, codec, types) : []
    this.words = wordsOf(column, codec)
    if (this.choices.length > 0) {
      this.items = [...this.choices, ...this.words]
    }
  }

  /** What is written in place of the list while it is empty, or null. */
  get message(): string | null {
    if (this.items.length > 0 || this.reference === null) {
      return null
    }
    return this.searching ? `Searching ${visible(this.reference.relation.name)}…` : this.notice
  }

  /** How many there are, with a `+` when the table can have more rows. */
  get total(): string {
    return `${this.items.length}${this.rows.length >= maxReferencedRows ? "+" : ""}`
  }

  /** Lists what matches the text of the cell, which has just changed. */
  follow(text: string): void {
    this.typed = text
    this.items = this.matching()
    this.highlighted = this.firstChoice()
  }

  /** Takes the rows that were read for a text. The suggestion the user went to stays. */
  receive(rows: readonly ReferencedRow[], text: string): void {
    const kept = this.items[this.highlighted]
    const first = this.firstChoice()
    const moved = this.highlighted !== first
    this.rows = rows
    this.rowsFor = text
    this.items = this.matching()
    const same = this.items.findIndex(
      ({ kind, text: other }) => kind === kept?.kind && other === kept.text,
    )
    this.highlighted = moved && same >= 0 ? same : this.firstChoice()
  }

  /** Goes that many suggestions further, around both ends. */
  move(step: number): void {
    const { length } = this.items
    if (length > 0) {
      const from = this.highlighted < 0 && step < 0 ? 0 : this.highlighted
      this.highlighted = wrapIndex(from + step, length)
    }
  }

  /** Closes the list until the text changes, and gives up what is being read. */
  close(): void {
    this.cancelSearch()
    this.hide()
  }

  /** Empties the list, which the rows that are being read then fill again. */
  hide(): void {
    this.items = []
    this.highlighted = -1
    this.notice = null
  }

  /** Replaces the search for rows by another one, which `stop` ends. */
  searchWith(stop: () => void): void {
    this.cancelSearch()
    this.stopSearch = stop
  }

  /** Ends the search for rows, whether it waits or runs. */
  cancelSearch(): void {
    this.stopSearch?.()
    this.stopSearch = null
    this.searching = false
  }

  private matching(): CellSuggestion[] {
    const typed = this.typed ?? ""
    const wanted = typed.trim().toLowerCase()
    if (wanted === "") {
      const values = [...this.choices, ...this.rowsMatching("")]
      // NULL and the default have keys of their own: alone, they are not worth a list.
      return values.length > 0 || this.words.some(({ kind }) => kind === "now")
        ? [...values, ...this.words]
        : []
    }
    const places = this.choices.map((one) => ({
      one,
      at: one.label.toLowerCase().indexOf(wanted),
    }))
    const found = [
      ...places.filter(({ at }) => at === 0).map(({ one }) => one),
      ...places.filter(({ at }) => at > 0).map(({ one }) => one),
    ]
    if (found.length === 1 && found[0]?.label === typed) {
      // It is written in full: there is nothing left to suggest.
      return []
    }
    const words = this.words.filter(({ label }) => label.toLowerCase().startsWith(wanted))
    return [...found, ...this.rowsMatching(wanted), ...words]
  }

  /** The rows for a text. While those of another text are all there is, the ones that still match. */
  private rowsMatching(wanted: string): CellSuggestion[] {
    const isFor = this.rowsFor?.trim().toLowerCase() === wanted
    const rows = isFor
      ? this.rows
      : this.rows.filter(
          ({ key, label }) =>
            key.toLowerCase().startsWith(wanted) || label?.toLowerCase().includes(wanted),
        )
    return rows.map(({ key, label }) => ({
      kind: "value",
      label: key,
      text: key,
      detail: label ?? "",
    }))
  }

  /**
   * The first suggestion, unless what is typed is a value by itself: `Tab` and `Enter` must then take
   * it as it is, whatever is listed below.
   */
  private firstChoice(): number {
    const typed = this.typed ?? ""
    return typed.trim() !== "" && this.items.length > 0 && !isValue(typed, this.codec) ? 0 : -1
  }
}
