// What is suggested below a field of a form: the names that match what is typed, and the one that
// would be taken. Any other text can still be typed.
import { wrapIndex } from "../actions.ts"
import type { FormValues } from "./dialog.ts"
import { bestMatches } from "./suggestion-list.ts"

/** The component that has the keys first while a field with suggestions has the cursor. */
export const formSuggestionsComponent = "form-suggestions"

/** Something that can be put in a field. */
export interface FieldSuggestion {
  /** The text it puts in the field, which is also what is shown and what is matched. */
  readonly value: string
  /** More about it, or an empty text. */
  readonly detail: string
}

/** Everything that can be suggested in a field, in order. `values` has the other fields too. */
export type Suggest = (values: FormValues) => readonly FieldSuggestion[]

/** The suggestions of a field. They are listed once something is typed, or when they are asked for. */
export class FormSuggestions {
  /** Those that are listed, the best first. */
  items: readonly FieldSuggestion[] = []
  /** The index of the one that would be taken, or -1: the field then keeps what is typed. */
  highlighted = -1
  private readonly suggest: Suggest
  /** Whether the text was changed since the user came to the field. */
  private typed = false

  constructor(suggest: Suggest) {
    this.suggest = suggest
  }

  /** The suggestion that would be taken, or null. */
  get current(): FieldSuggestion | null {
    return this.highlighted < 0 ? null : (this.items[this.highlighted] ?? null)
  }

  /** Lists what matches the text of the field, which has just changed. */
  follow(text: string, values: FormValues): void {
    this.typed = true
    this.items = this.matching(text, values)
    // Any text is a value: one has to go to a suggestion to take it.
    this.highlighted = -1
  }

  /**
   * Goes that many suggestions further, around both ends. Opens the list when it is closed: on what
   * matches the text that was typed, or on everything when nothing was typed or nothing matches.
   */
  move(step: number, text: string, values: FormValues): void {
    if (this.items.length === 0) {
      const found = this.typed ? this.matching(text, values) : []
      this.items = found.length > 0 ? found : this.suggest(values)
      this.highlighted = -1
    }
    const { length } = this.items
    if (length > 0) {
      const from = this.highlighted < 0 && step < 0 ? 0 : this.highlighted
      this.highlighted = wrapIndex(from + step, length)
    }
  }

  /** Closes the list until the text changes, or until it is asked for. */
  close(): void {
    this.items = []
    this.highlighted = -1
  }

  /** Closes the list because the user goes elsewhere. */
  leave(): void {
    this.close()
    this.typed = false
  }

  private matching(text: string, values: FormValues): readonly FieldSuggestion[] {
    const all = this.suggest(values)
    const labels = all.map(({ value }) => value)
    const found: FieldSuggestion[] = []
    for (const index of bestMatches(labels, text)) {
      const one = all[index]
      if (one !== undefined) {
        found.push(one)
      }
    }
    // Written in full, there is nothing left to suggest.
    return found.length === 1 && found[0]?.value === text ? [] : found
  }
}
