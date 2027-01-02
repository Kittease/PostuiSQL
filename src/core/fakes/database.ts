import type {
  CatalogSnapshot,
  Column,
  EnumType,
  ForeignKey,
  Relation,
  RelationDetail,
} from "../catalog.ts"
import type { PgError } from "../errors.ts"
import type { Field, Notice, ResultSet, Row, Value } from "../result.ts"
import { normalize } from "./tokens.ts"

/** A relation of a fake database, with its rows. */
export interface FakeTable {
  readonly relation: Relation
  readonly detail: RelationDetail
  /** The query of a view, or null for a table. */
  readonly viewSql: string | null
  /** Every row, in the order a `SELECT` without `ORDER BY` returns them. */
  rows: readonly Row[]
}

/** The result a test prepares for a statement. What is left out is empty. */
export interface FakeAnswer {
  readonly fields?: readonly Field[]
  readonly rows?: readonly Row[]
  /** Defaults to `SELECT` and the count of rows. */
  readonly command?: string
  readonly notices?: readonly Notice[]
}

/** What a fake database is made of. */
export interface FakeContent {
  readonly name: string
  readonly tables: readonly FakeTable[]
  readonly foreignKeys: readonly ForeignKey[]
  readonly enums: readonly EnumType[]
}

/** Describes a computed column, for the results a test prepares. The type defaults to `text`. */
export function computedField(name: string, typeOid = 25): Field {
  return { name, typeOid, typeModifier: -1, tableOid: 0, columnNumber: 0 }
}

/** Describes a column read from a table. */
export function columnField(relation: Relation, column: Column): Field {
  const size = /\((\d+)(?:,(\d+))?\)/.exec(column.typeName)
  let typeModifier = -1
  if (size !== null) {
    const first = Number(size[1])
    typeModifier = size[2] === undefined ? first + 4 : first * 65536 + Number(size[2]) + 4
  }
  return {
    name: column.name,
    typeOid: column.typeOid,
    typeModifier,
    tableOid: relation.oid,
    columnNumber: column.number,
  }
}

/** The count of rows a command tag ends with, or null when it has none. */
function countOf(command: string): number | null {
  const count = /\s(\d+)$/.exec(command)
  return count === null ? null : Number(count[1])
}

/** A database in memory. Tests change its content directly and read it back. */
export class FakeDatabase {
  readonly name: string
  readonly tables: FakeTable[]
  readonly foreignKeys: ForeignKey[]
  readonly enums: EnumType[]
  private answers = new Map<string, ResultSet>()
  private failures: { text: string; error: PgError }[] = []
  /** How many sessions were opened on it. */
  private sessions = 0

  constructor(content: FakeContent) {
    this.name = content.name
    this.tables = [...content.tables]
    this.foreignKeys = [...content.foreignKeys]
    this.enums = [...content.enums]
  }

  /** Counts a session, and gives it its number. */
  openSession(): number {
    this.sessions += 1
    return this.sessions
  }

  /**
   * Prepares the result of a statement, for SQL the fake does not understand. Comments, spaces
   * and the case of unquoted words do not matter when the statement is looked up.
   */
  respond(sql: string, answer: FakeAnswer): void {
    const rows = answer.rows ?? []
    const command = answer.command ?? `SELECT ${rows.length}`
    this.answers.set(normalize(sql), {
      fields: answer.fields ?? [],
      rows,
      command,
      rowCount: countOf(command),
      notices: answer.notices ?? [],
    })
  }

  /** Makes every statement that contains `text` fail with `error`. */
  failOn(text: string, error: PgError): void {
    this.failures.push({ text, error })
  }

  /** The prepared error for a statement, or null. */
  failureFor(sql: string): PgError | null {
    return this.failures.find((failure) => sql.includes(failure.text))?.error ?? null
  }

  /** The prepared result for a statement, or null. */
  answerFor(sql: string): ResultSet | null {
    return this.answers.get(normalize(sql)) ?? null
  }

  /** Finds a relation. Without a schema, looks in `public`. */
  find(name: string, schema = "public"): FakeTable | null {
    const found = this.tables.find(
      ({ relation }) => relation.name === name && relation.schema === schema,
    )
    return found ?? null
  }

  /** The rows of a relation as objects, to check what was written. */
  records(name: string, schema = "public"): Record<string, Value>[] {
    const table = this.find(name, schema)
    if (table === null) {
      throw new Error(`The fake database has no relation ${schema}.${name}.`)
    }
    return table.rows.map((row) => {
      const record: Record<string, Value> = {}
      table.relation.columns.forEach((column, index) => {
        record[column.name] = row[index] ?? null
      })
      return record
    })
  }

  /** The catalog as it is now. */
  snapshot(): CatalogSnapshot {
    const relations = this.tables.map((table) => table.relation)
    const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
    relations.sort((a, b) => order(a.schema, b.schema) || order(a.name, b.name))
    const system = ["information_schema", "pg_catalog"]
    const names = new Set(["public", ...relations.map((relation) => relation.schema)])
    return {
      database: this.name,
      schemas: [
        ...[...names]
          .filter((name) => !system.includes(name))
          .sort(order)
          .map((name) => ({ name, system: false })),
        ...system.map((name) => ({ name, system: true })),
      ],
      relations,
      foreignKeys: [...this.foreignKeys],
      enums: [...this.enums],
      searchPath: ["public"],
    }
  }
}
