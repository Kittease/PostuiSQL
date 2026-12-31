// The layout of the panels as a tree: "Layout" in docs/spec.md. It knows panels by their numbers
// only. What each one needs, and where it goes on a screen, is in src/ui/place-layout.ts.
//
// A layout is written as one line, such as `1/2/3/4 | 5/6`: "Writing a layout" has the grammar.

/** The size that was given to a part: columns in a row and rows in a column, borders included. */
export interface PartSize {
  readonly amount: number
  /** What the amount counts: columns or rows, or hundredths of the row or the column. */
  readonly unit: "cells" | "percent"
}

/**
 * A part of a layout. The three kinds have the same properties, as scriptc wants of objects that are
 * used together: make them with `panelPart` and `groupPart`.
 */
export interface PanelLayout {
  /** A panel, a row of parts side by side, or a column of parts one above the other. */
  readonly kind: "panel" | "row" | "column"
  /** The number of the panel, from 1, or 0 for a row or a column. */
  readonly panel: number
  /** Whether the panel is off the screen, and keeps its place. Always false for a row or a column. */
  readonly hidden: boolean
  /** The parts of a row, from the left, or of a column, from the top. Empty for a panel. */
  readonly parts: readonly PanelLayout[]
  /** Null for a size that follows the screen and the content. */
  readonly size: PartSize | null
}

/** A panel, by its number. */
export function panelPart(panel: number, hidden: boolean, size: PartSize | null): PanelLayout {
  return { kind: "panel", panel, hidden, parts: [], size }
}

/** A row or a column. It has at least two parts, and none of its own kind. */
export function groupPart(
  kind: "row" | "column",
  parts: readonly PanelLayout[],
  size: PartSize | null,
): PanelLayout {
  return { kind, panel: 0, hidden: false, parts, size }
}

/** The panels of the default layout: the lists, SQL and Results. */
const lists: readonly number[] = [1, 2, 3, 4]
const sql = 5
const results = 6

/** The largest size in columns or rows. No screen has as many. */
const mostCells = 9999

/** How many parentheses can be inside one another. Six panels never need more than five. */
const maxDepth = 10

/** A mistake in the line of a layout. The message is written for the user, and says where it is. */
export class PanelLayoutError extends Error {
  /** Where the mistake is in the line, in characters, counted from 1. */
  readonly position: number

  constructor(message: string, position: number) {
    super(message)
    this.name = "PanelLayoutError"
    this.position = position
  }
}

/** A part with another size, or with none for null. */
export function withSize(layout: PanelLayout, size: PartSize | null): PanelLayout {
  const { kind, panel, hidden, parts } = layout
  return { kind, panel, hidden, parts, size }
}

/** Parts in a row or a column: a row in a row is one row, and one part alone is that part. */
export function joinParts(kind: "row" | "column", parts: readonly PanelLayout[]): PanelLayout {
  const flat = parts.flatMap((part) => (part.kind === kind ? part.parts : [part]))
  const only = flat.length === 1 ? flat[0] : undefined
  return only ?? groupPart(kind, flat, null)
}

/** The panels of a layout, or only the hidden ones, in the order of the tree. */
export function panelsIn(layout: PanelLayout, onlyHidden: boolean): number[] {
  if (layout.kind !== "panel") {
    return layout.parts.flatMap((part) => panelsIn(part, onlyHidden))
  }
  return onlyHidden && !layout.hidden ? [] : [layout.panel]
}

/** Puts a hidden panel right above or below another one, in the column of that one. */
function withNeighbour(
  layout: PanelLayout,
  panel: number,
  neighbour: number,
  place: "above" | "below",
): PanelLayout {
  const added = panelPart(neighbour, true, null)
  const stack = (part: PanelLayout) => (place === "above" ? [added, part] : [part, added])
  if (layout.kind === "panel") {
    // The new column takes the room of the panel, and so its size.
    return layout.panel === panel
      ? groupPart("column", stack(withSize(layout, null)), layout.size)
      : layout
  }
  const isColumn = layout.kind === "column"
  const parts = layout.parts.flatMap((part) =>
    isColumn && part.panel === panel ? stack(part) : [withNeighbour(part, panel, neighbour, place)],
  )
  return groupPart(isColumn ? "column" : "row", parts, layout.size)
}

/** Adds the panels that a line leaves out, hidden, where they will be when they are shown. */
function withMissing(layout: PanelLayout): PanelLayout {
  const present = panelsIn(layout, false)
  const hide = (panel: number) => panelPart(panel, true, null)
  let whole = layout
  if (!present.includes(sql) && !present.includes(results)) {
    whole = joinParts("row", [whole, joinParts("column", [hide(sql), hide(results)])])
  } else if (!present.includes(sql)) {
    whole = withNeighbour(whole, results, sql, "above")
  } else if (!present.includes(results)) {
    whole = withNeighbour(whole, sql, results, "below")
  }
  const missing = lists.filter((panel) => !present.includes(panel))
  return missing.length === 0
    ? whole
    : joinParts("row", [joinParts("column", missing.map(hide)), whole])
}

/** A part that was read, and where its size is in the line: 0 without one. */
interface ReadPart {
  readonly layout: PanelLayout
  readonly sizeAt: number
}

function isDigit(character: string | undefined): boolean {
  return character !== undefined && character >= "0" && character <= "9"
}

/** Reads the line of a layout from left to right. */
class LineReader {
  private readonly line: string
  /** The index of the next character. */
  private index = 0
  /** How many parentheses are open. */
  private depth = 0
  /** Where each panel that was read is in the line, by its number. */
  private readonly places = new Map<number, number>()

  constructor(line: string) {
    this.line = line
  }

  read(): PanelLayout {
    if (this.next() === undefined) {
      throw new PanelLayoutError(
        "The layout is empty. Write the number of at least one panel, such as 5 | 6.",
        1,
      )
    }
    const { layout, sizeAt } = this.group("row")
    if (this.next() !== undefined) {
      this.failAfterPart()
    }
    if (sizeAt > 0) {
      throw new PanelLayoutError(
        `The size at character ${sizeAt} is that of the whole layout, which always fills the screen. Remove it.`,
        sizeAt,
      )
    }
    if (panelsIn(layout, true).length === this.places.size) {
      throw new PanelLayoutError(
        "Every panel of the layout is hidden. Remove the - before at least one of them.",
        1,
      )
    }
    return layout
  }

  /** The next character that is not a blank, or undefined at the end. */
  private next(): string | undefined {
    while (this.index < this.line.length && /\s/.test(this.line.charAt(this.index))) {
      this.index++
    }
    return this.index < this.line.length ? this.line.charAt(this.index) : undefined
  }

  /** Reads parts with `|` between them, or with `/`, which binds more tightly. */
  private group(kind: "row" | "column"): ReadPart {
    const separator = kind === "row" ? "|" : "/"
    const parts: ReadPart[] = [kind === "row" ? this.group("column") : this.part()]
    while (this.next() === separator) {
      this.index++
      parts.push(kind === "row" ? this.group("column") : this.part())
    }
    const only = parts.length === 1 ? parts[0] : undefined
    if (only !== undefined) {
      return only
    }
    for (const { layout, sizeAt } of parts) {
      if (layout.kind === kind && sizeAt > 0) {
        throw new PanelLayoutError(
          `The size at character ${sizeAt} is that of a ${kind} inside a ${kind}, which are one ${kind}. Give a size to its parts instead.`,
          sizeAt,
        )
      }
    }
    const layouts = parts.map(({ layout }) => layout)
    return { layout: joinParts(kind, layouts), sizeAt: 0 }
  }

  /** Reads a panel, or a group in parentheses, with its size. */
  private part(): ReadPart {
    let { layout, sizeAt } = this.next() === "(" ? this.parentheses() : this.panel()
    while (this.next() === ":") {
      const colonAt = this.index + 1
      this.index++
      this.next()
      const at = this.index + 1
      const size = this.size(colonAt)
      if (sizeAt > 0) {
        throw new PanelLayoutError(
          `The size at character ${at} is the second one of the same part. Keep only one.`,
          at,
        )
      }
      layout = withSize(layout, size)
      sizeAt = at
    }
    return { layout, sizeAt }
  }

  private parentheses(): ReadPart {
    const at = this.index + 1
    if (this.depth === maxDepth) {
      throw new PanelLayoutError(
        `Too many parentheses are inside one another at character ${at}. Remove those that are not needed.`,
        at,
      )
    }
    this.depth++
    this.index++
    const group = this.group("row")
    const end = this.next()
    if (end === undefined) {
      throw new PanelLayoutError(
        `The parenthesis opened at character ${at} is never closed. Add ) at the end of its group.`,
        at,
      )
    }
    if (end !== ")") {
      this.failAfterPart()
    }
    this.index++
    this.depth--
    return group
  }

  private panel(): ReadPart {
    const first = this.next()
    const hidden = first === "-"
    if (hidden) {
      const at = this.index + 1
      this.index++
      if (!isDigit(this.next())) {
        throw new PanelLayoutError(
          `The - at character ${at} must be followed by the number of a panel. To hide several panels, write - before each one.`,
          at,
        )
      }
    } else if (first === undefined || "|/):".includes(first)) {
      const at = this.index + 1
      throw new PanelLayoutError(
        `A panel is missing at character ${at}. Write its number, or a group in parentheses.`,
        at,
      )
    } else if (!isDigit(first)) {
      this.failAtUnknown()
    }
    const at = this.index + 1
    const digits = this.digits()
    const panel = Number(digits)
    if (digits.length > 1 || panel < 1 || panel > results) {
      throw new PanelLayoutError(
        `There is no panel ${digits}, at character ${at}. The panels are 1 to ${results}.`,
        at,
      )
    }
    const before = this.places.get(panel)
    if (before !== undefined) {
      throw new PanelLayoutError(
        `Panel ${panel} is written twice, at characters ${before} and ${at}. Keep only one.`,
        at,
      )
    }
    this.places.set(panel, at)
    return { layout: panelPart(panel, hidden, null), sizeAt: 0 }
  }

  /** Reads what follows a colon. */
  private size(colonAt: number): PartSize {
    const at = this.index + 1
    const digits = this.digits()
    if (digits === "") {
      throw new PanelLayoutError(
        `A size is missing after the : at character ${colonAt}. Write a number of columns or rows, or a percentage such as 30%.`,
        colonAt,
      )
    }
    const isPercent = this.next() === "%"
    if (isPercent) {
      this.index++
    }
    const amount = Number(digits)
    if (amount < 1 || amount > (isPercent ? 100 : mostCells)) {
      throw new PanelLayoutError(
        `The size at character ${at} must be from 1 to ${mostCells} columns or rows, or from 1% to 100%.`,
        at,
      )
    }
    return { amount, unit: isPercent ? "percent" : "cells" }
  }

  private digits(): string {
    const start = this.index
    while (this.index < this.line.length && isDigit(this.line.charAt(this.index))) {
      this.index++
    }
    return this.line.slice(start, this.index)
  }

  /** Refuses what is after a part, and is neither a separator nor the end of its group. */
  private failAfterPart(): never {
    const at = this.index + 1
    const character = this.line.charAt(this.index)
    if (character === ")") {
      throw new PanelLayoutError(
        `The parenthesis closed at character ${at} was never opened. Remove it, or add ( before its group.`,
        at,
      )
    }
    if (isDigit(character) || character === "(" || character === "-") {
      throw new PanelLayoutError(
        `Nothing says where the part at character ${at} goes. Write | before it to put it beside the one before, or / to put it below.`,
        at,
      )
    }
    return this.failAtUnknown()
  }

  private failAtUnknown(): never {
    const at = this.index + 1
    // Quoted as JSON, so that a control character is never printed.
    const character = JSON.stringify(Array.from(this.line.slice(this.index, this.index + 2))[0])
    throw new PanelLayoutError(
      `${character} at character ${at} means nothing in a layout. Write numbers of panels with | / ( ) - : and % only.`,
      at,
    )
  }
}

/**
 * Reads the line of a layout. The result has every panel: those that the line leaves out are hidden,
 * the lists in a column on the far left, SQL above Results and Results below SQL.
 *
 * @throws {PanelLayoutError} at the first mistake.
 */
export function parsePanelLayout(line: string): PanelLayout {
  return withMissing(new LineReader(line).read())
}

function sizeText(size: PartSize | null): string {
  return size === null ? "" : `:${size.amount}${size.unit === "percent" ? "%" : ""}`
}

/** The line of a layout, with every panel that is in it. */
function lineOf({ kind, panel, hidden, parts, size }: PanelLayout): string {
  if (kind === "panel") {
    return `${hidden ? "-" : ""}${panel}${sizeText(size)}`
  }
  const texts = parts.map((part) => {
    const needsGroup = part.kind === "row" || (part.kind === "column" && part.size !== null)
    return needsGroup ? `(${lineOf(withSize(part, null))})${sizeText(part.size)}` : lineOf(part)
  })
  return texts.join(kind === "row" ? " | " : "/")
}

/**
 * A layout without some of its panels, or null when nothing is left. A part that is left alone in its
 * row or its column takes the place of that one, and its size.
 */
export function withoutPanels(layout: PanelLayout, panels: readonly number[]): PanelLayout | null {
  const { kind } = layout
  if (kind === "panel") {
    return panels.includes(layout.panel) ? null : layout
  }
  const parts = layout.parts.flatMap((part) => {
    const kept = withoutPanels(part, panels)
    return kept === null ? [] : [kept]
  })
  return parts.length === 0 ? null : withSize(joinParts(kind, parts), layout.size)
}

/** Whether two layouts are the same, with the same panels hidden and the same sizes. */
export function isSameLayout(one: PanelLayout, other: PanelLayout): boolean {
  return (
    one.kind === other.kind &&
    one.panel === other.panel &&
    one.hidden === other.hidden &&
    one.size?.amount === other.size?.amount &&
    one.size?.unit === other.size?.unit &&
    one.parts.length === other.parts.length &&
    one.parts.every((part, index) => {
      const same = other.parts[index]
      return same !== undefined && isSameLayout(part, same)
    })
  )
}

/**
 * The line of a layout, which `parsePanelLayout` reads back as the same layout. It leaves out the
 * hidden panels that reading puts back in the same place, such as the lists of `5 | 6`.
 *
 * @param layout has the six panels, one of them shown, and no size of its own.
 */
export function writePanelLayout(layout: PanelLayout): string {
  const hidden = panelsIn(layout, true)
  let line = lineOf(layout)
  // Every choice of hidden panels to leave out: at most 32, for the five that can be hidden.
  for (let choice = 1; choice < 2 ** hidden.length; choice++) {
    const omitted = hidden.filter((_, index) => Math.floor(choice / 2 ** index) % 2 === 1)
    const rest = withoutPanels(layout, omitted)
    if (rest !== null && rest.size === null && isSameLayout(withMissing(rest), layout)) {
      const shorter = lineOf(rest)
      line = shorter.length < line.length ? shorter : line
    }
  }
  return line
}
