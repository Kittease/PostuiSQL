// What every `CREATE TABLE` must pass, whoever wrote it.
import assert from "node:assert/strict"
import type { Dialect } from "../../src/core/index.ts"
import {
  columnWith,
  type Place,
  readTableStatement,
  replaceColumn,
  type TableStatement,
} from "../../src/sql/table-statement.ts"

/**
 * Checks that a statement is the same once it is written again: by a change of nothing, and by one
 * that gives to each column the name, the type and the default that it has. Returns what was read.
 */
export function unchangedTexts(sql: string, dialect: Dialect): TableStatement {
  const table = readTableStatement(sql, dialect)
  assert.ok(table !== null, sql)
  assert.ok(table.columns.length > 0, sql)
  const textOf = (place: Place | null) =>
    place === null ? null : sql.slice(place.start, place.end)
  for (const column of table.columns) {
    const nothing = {
      name: null,
      type: null,
      nullable: null,
      default: null,
      dropsTextOptions: false,
    }
    assert.equal(replaceColumn(table, column, nothing), sql)
    assert.equal(columnWith(table, column, nothing), sql.slice(column.start, column.end))
    const same = {
      name: textOf(column.namePlace),
      type: textOf(column.type),
      nullable: column.nullable,
      // A default that stays null says that there is none: `NOT NULL` would drop it.
      default: { expression: textOf(column.defaultValue) },
      dropsTextOptions: false,
    }
    assert.equal(replaceColumn(table, column, same), sql)
  }
  return table
}
