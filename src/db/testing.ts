// Catalogs written in a few words, and layouts drawn with characters, for the tests of this folder.

import { truncate, widthOf } from "tui"
import { fakeColumn, fakeTable } from "../core/fakes/index.ts"
import type { CatalogSnapshot, ForeignKey } from "../core/index.ts"
import type { RelationBox, RelationsLayout, Segment } from "./relations-layout.ts"

/**
 * Builds a catalog from the columns of each table, separated by spaces, and foreign keys such as
 * `"orders.customer_id > customers.id"` or `"a.x,y > b.x,y"`. The first column is the primary key.
 */
export function catalogOf(
  tables: Readonly<Record<string, string>>,
  references: readonly string[],
): CatalogSnapshot {
  const end = (text: string) => {
    const [name = "", columns = ""] = text.split(".")
    return { ref: { schema: "public", name }, columns: columns.split(",") }
  }
  const relations = Object.entries(tables).map(([name, list], index) => {
    const names = list.split(" ")
    return fakeTable({
      oid: 20_000 + index,
      name,
      columns: names.map((column) => fakeColumn(column, "bigint")),
      primaryKey: names.slice(0, 1),
      rows: [],
    }).relation
  })
  const foreignKeys = references.map((text): ForeignKey => {
    const [from, to] = text.split(" > ").map(end)
    if (from === undefined || to === undefined) {
      throw new Error(`${text} is not a foreign key.`)
    }
    return {
      name: `${from.ref.name}_${from.columns.join("_")}`,
      from: from.ref,
      columns: from.columns,
      to: to.ref,
      referencedColumns: to.columns,
      onUpdate: "no-action",
      onDelete: "no-action",
    }
  })
  return {
    database: "test",
    schemas: [{ name: "public", system: false }],
    relations,
    foreignKeys,
    enums: [],
    searchPath: ["public"],
  }
}

/** The character that joins some sides of a cell: right counts 1, down 2, left 4 and up 8. */
const lines = [..." ─│╭──╮┬│╰│├╯┴┤┼"]

/** Draws a layout with characters, for tests to compare. Each column ends with its marks. */
export function renderLayout(
  layout: RelationsLayout,
  area: { readonly columns: number; readonly rows: number },
): string {
  const sides = Array.from({ length: area.rows }, () => Array<number>(area.columns).fill(0))
  const texts = sides.map((row) => row.map(() => ""))
  const join = (x: number, y: number, side: number) => {
    const row = sides[y] as number[]
    row[x] = (row[x] as number) | side
  }
  const write = (x: number, y: number, text: string) => {
    for (const [index, character] of [...text].entries()) {
      ;(texts[y] as string[])[x + index] = character
    }
  }

  for (const { segments } of layout.edges) {
    for (const { from, to } of segments) {
      const [step, back] = from.y === to.y ? [1, 4] : [2, 8]
      const forward = from.x < to.x || from.y < to.y
      const [start, end] = forward ? [from, to] : [to, from]
      for (let x = start.x, y = start.y; x < end.x || y < end.y; ) {
        join(x, y, step)
        x += step === 1 ? 1 : 0
        y += step === 2 ? 1 : 0
        join(x, y, back)
      }
    }
    const [first, last] = [segments[0], segments[segments.length - 1]]
    if (first !== undefined && last !== undefined) {
      const onLeft = layout.boxes.some((box) => box.x === first.from.x + 1 && contains(box, first))
      join(first.from.x, first.from.y, onLeft ? 1 : 4)
      write(last.to.x, last.to.y, last.to.x < last.from.x ? "◀" : "▶")
    }
  }
  for (const box of layout.boxes) {
    const inner = box.columns - 2
    const title = truncate(box.title, inner - 4)
    write(box.x, box.y, `╭─ ${title} ${"─".repeat(inner - widthOf(title) - 3)}╮`)
    for (let index = 0; index < box.rows - 2; index++) {
      const column = box.listed[index]
      const marks = `${column?.primaryKey ? " pk" : ""}${column?.foreignKey ? " fk" : ""} `
      const name = column?.name ?? `… ${box.hiddenColumns} more`
      const text = truncate(name, inner - 1 - marks.length)
      const space = " ".repeat(inner - 1 - marks.length - widthOf(text))
      write(box.x, box.y + 1 + index, `│ ${text}${space}${marks}│`)
    }
    write(box.x, box.y + box.rows - 1, `╰${"─".repeat(inner)}╯`)
  }
  return sides
    .map((row, y) =>
      row
        .map((side, x) => texts[y]?.[x] || lines[side])
        .join("")
        .trimEnd(),
    )
    .join("\n")
    .trimEnd()
}

function contains(box: RelationBox, { from }: Segment): boolean {
  return from.y > box.y && from.y < box.y + box.rows - 1
}
