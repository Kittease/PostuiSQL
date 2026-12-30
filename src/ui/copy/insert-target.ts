// Which table the rows of a result can be inserted into, to write them as SQL.
import { type Field, type Relation, visible } from "../../core/index.ts"
import type { InsertColumn } from "../../io/sql.ts"

/** What `insertWriter` needs to write rows for a table. */
export interface InsertTarget {
  readonly kind: "table"
  readonly schema: string
  readonly table: string
  /** One for each field, in the same order, with its name in the table. */
  readonly columns: readonly InsertColumn[]
}

/** Why the rows cannot be written as SQL. */
export interface NoTarget {
  readonly kind: "none"
  /** Sentences for the user, which say what to do. */
  readonly reason: string
}

/**
 * Finds the table that columns come from. There is none when one of them is computed, is there
 * twice or comes from another table: its values would have no place in the statement.
 */
export function insertTarget(
  fields: readonly Field[],
  relations: readonly Relation[],
): InsertTarget | NoTarget {
  let target: Relation | null = null
  const numbers = new Set<number>()
  const columns: InsertColumn[] = []
  for (const { name, tableOid, columnNumber } of fields) {
    const shown = visible(name)
    const relation = relations.find(({ oid }) => oid === tableOid)
    const column = relation?.columns.find(({ number }) => number === columnNumber)
    if (relation === undefined || column === undefined) {
      return none(`${shown} is not a column of a table`)
    }
    target ??= relation
    if (relation.oid !== target.oid) {
      const table = visible(`${relation.schema}.${relation.name}`)
      return none(`${shown} comes from another table, ${table}`)
    }
    if (numbers.has(columnNumber)) {
      return none(`${shown} is there twice`)
    }
    numbers.add(columnNumber)
    columns.push({
      name: column.name,
      typeOid: column.typeOid,
      generated: column.generated,
      identityAlways: column.identity === "always",
    })
  }
  return target === null
    ? none("There are no columns")
    : { kind: "table", schema: target.schema, table: target.name, columns }
}

function none(problem: string): NoTarget {
  return {
    kind: "none",
    reason: `SQL needs the columns of one table: ${problem}. Hide it with zc, or copy as csv or json.`,
  }
}
