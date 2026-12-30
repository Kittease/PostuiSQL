// What the user chose for the columns of a result: how wide they are, and which are hidden. It is
// apart from the grid, so that the rows of the same buffer can be read again without losing it.

/** The narrowest a column gets: a character, and the sign that the rest is cut. */
export const minChosenWidth = 2

/** The widest a column gets. The renderers of cells do not read much more of a value. */
export const maxChosenWidth = 160

/**
 * The names of the columns of a result, with a number after those that are repeated: a choice
 * follows its column when a statement returns more columns, or the same in another order.
 */
export function columnKeys(names: readonly string[]): string[] {
  const seen = new Map<string, number>()
  return names.map((name) => {
    const before = seen.get(name) ?? 0
    seen.set(name, before + 1)
    // A line feed, so that a repeated `a` is not taken for a column named `a 2`.
    return before === 0 ? name : `${name}\n${before + 1}`
  })
}

/** The choices for the columns of one buffer, by the keys that `columnKeys` gives. */
export class ColumnChoices {
  private readonly widths = new Map<string, number>()
  private readonly hidden = new Set<string>()

  /** The width chosen for a column, or null when it follows its content. */
  widthOf(key: string): number | null {
    return this.widths.get(key) ?? null
  }

  /** Chooses the width of a column. */
  setWidth(key: string, width: number): void {
    this.widths.set(key, width)
  }

  /** Lets every column follow its content again. */
  resetWidths(): void {
    this.widths.clear()
  }

  /** Whether a column is hidden. */
  isHidden(key: string): boolean {
    return this.hidden.has(key)
  }

  /** Hides a column. It keeps its width. */
  hide(key: string): void {
    this.hidden.add(key)
  }

  /** Shows a column again. */
  show(key: string): void {
    this.hidden.delete(key)
  }
}
