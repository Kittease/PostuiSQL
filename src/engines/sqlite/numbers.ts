// SQLite knows its tables, columns and types by their names only. The rest of the program knows them
// by numbers, which are given here.
import type { RowNumber } from "../../core/catalog.ts"
import type { Field } from "../../core/result.ts"
import type { TypeDefinition } from "../../core/type-definition.ts"
import type { SourceColumn } from "./database-file.ts"
import { declaredNumber, knownTypes } from "./types.ts"

/** The number of the rows of a table, unless one of its columns has this name. */
export const rowid: RowNumber = { name: "rowid", number: -1 }

/**
 * The numbers of a connection, each given when a name is met for the first time, and the same until
 * the end. The fields of a result and the catalog must ask the same object.
 */
export class Numbers {
  readonly #tables = new Map<string, number>()
  readonly #columns = new Map<string, number>()
  readonly #typeNumbers = new Map(knownTypes.map(({ name, oid }) => [folded(name), oid]))
  readonly #types: TypeDefinition[] = []

  /** The types met so far that `knownTypes` does not have, as the first column declared them. */
  get types(): readonly TypeDefinition[] {
    return this.#types
  }

  /** The number of a table. A table that is dropped and created again keeps it. */
  table(schema: string, name: string): number {
    return numberOf(this.#tables, JSON.stringify([folded(schema), folded(name)]))
  }

  /** The number of a column, by the number of its table. It says nothing of its place there. */
  column(table: number, name: string): number {
    return numberOf(this.#columns, `${table} ${folded(name)}`)
  }

  /**
   * The number of a declared type, which also tells its affinity: see `typeNumbers`. 0 for a column
   * without one, which takes any value as it is, and for one declared as `ANY`.
   */
  type(declared: string | null): number {
    if (declared === null || declared === "") {
      return 0
    }
    const key = folded(declared)
    const known = this.#typeNumbers.get(key)
    if (known !== undefined) {
      return known
    }
    const oid = declaredNumber(this.#typeNumbers.size + 1, declared)
    this.#typeNumbers.set(key, oid)
    this.#types.push({ kind: "other", oid, name: declared, arrayOid: 0, delimiter: "," })
    return oid
  }

  /** A column of a result, with the numbers of where its values come from. */
  field({ name, schema, table, column, type, held }: SourceColumn): Field {
    const tableOid = schema === null || table === null ? 0 : this.table(schema, table)
    return {
      name,
      typeOid: this.type(type) + held,
      typeModifier: -1,
      tableOid,
      columnNumber:
        tableOid === 0 ? 0 : column === null ? rowid.number : this.column(tableOid, column),
    }
  }
}

/** SQLite compares names without the case of the letters from A to Z, and of no others. */
export function folded(name: string): string {
  return name.replace(/[A-Z]+/g, (letters) => letters.toLowerCase())
}

/** Numbers start at 1: 0 means "computed". */
function numberOf(numbers: Map<string, number>, key: string): number {
  const known = numbers.get(key)
  if (known !== undefined) {
    return known
  }
  const number = numbers.size + 1
  numbers.set(key, number)
  return number
}
