// Catalogs written in a few words, for the tests of this folder.

import { fakeColumn, fakeTable } from "../core/fakes/index.ts"
import type { CatalogSnapshot, ForeignKey } from "../core/index.ts"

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
