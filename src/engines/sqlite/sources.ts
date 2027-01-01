// Where the columns of a result come from. SQLite tells the table that holds the values, but not that
// they went through a view, where two columns of one table can be of two rows, nor whether `rowid` is
// the number of the row or a column with this name. Editing a cell must not write another row, so both
// are found here: SQLite names each column that it reads when it prepares a statement.
import type { DatabaseSync, StatementSync } from "node:sqlite"
import type { SourceColumn } from "./database-file.ts"
import { folded, rowid } from "./numbers.ts"

/** `SQLITE_READ`: a statement reads a column. */
const readAction = 20

/** How SQLite names the number of a row when it tells that a statement reads it. */
const readNumber = "ROWID"

/** A column that a statement reads. */
export interface ColumnRead {
  readonly schema: string
  readonly table: string
  readonly column: string
  /** The view, the `WITH` query or the trigger that reads it. Null for the statement itself. */
  readonly via: string | null
}

/** A statement that is ready to run, with what it reads. */
export interface Watched {
  readonly statement: StatementSync
  /** Null when SQLite cannot tell: Node has it since 24.10. */
  readonly reads: readonly ColumnRead[] | null
}

/** Prepares a statement, and notes what it reads. */
export function prepareWatched(db: DatabaseSync, sql: string): Watched {
  if (typeof db.setAuthorizer !== "function") {
    return { statement: db.prepare(sql), reads: null }
  }
  const reads: ColumnRead[] = []
  db.setAuthorizer((action, table, column, schema, via) => {
    if (action === readAction) {
      reads.push({ schema: schema ?? "", table: table ?? "", column: column ?? "", via })
    }
    // `SQLITE_OK`: nothing is refused.
    return 0
  })
  try {
    return { statement: db.prepare(sql), reads }
  } finally {
    db.setAuthorizer(null)
  }
}

/** What a column of a result comes from. */
interface Source {
  readonly schema: string | null
  readonly table: string | null
  /** Null for the number of the row. */
  readonly column: string | null
}

/** What is computed, and a column whose row cannot be told: nothing edits them. */
const computed: Source = { schema: null, table: null, column: null }

/** What `StatementSync.columns` tells of a column. */
export interface DescribedColumn {
  readonly name: string
  readonly database: string | null
  readonly table: string | null
  readonly column: string | null
  readonly type: string | null
}

/**
 * The columns of the result of a statement, with where their values come from.
 *
 * @param reads what `prepareWatched` noted. Without it, what may be wrong counts as computed.
 */
export function sourcesOf(
  db: DatabaseSync,
  sql: string,
  described: readonly DescribedColumn[],
  reads: readonly ColumnRead[] | null,
): readonly SourceColumn[] {
  const views = new Views(db, sql, reads)
  return described.map(({ name, database, table, column, type }): SourceColumn => {
    const source =
      database === null || table === null || column === null
        ? computed
        : (views.sourceOf(name, database, table) ??
          ownSource(db, sql, reads, database, table, column))
    return {
      name,
      schema: source.schema,
      table: source.table,
      column: source.column,
      type,
      held: 0,
    }
  })
}

/** The source of a column that the statement reads from its table. */
function ownSource(
  db: DatabaseSync,
  sql: string,
  reads: readonly ColumnRead[] | null,
  schema: string,
  table: string,
  column: string,
): Source {
  // SQLite names the number so. A column has the letters that its table gives it.
  if (column !== rowid.name) {
    return { schema, table, column }
  }
  const named = db
    .prepare("SELECT name FROM pragma_table_xinfo(?, ?) WHERE name = 'rowid' COLLATE NOCASE")
    .all(table, schema)
  const [real] = named
  if (real === undefined) {
    return { schema, table, column: null }
  }
  if (real.name !== rowid.name) {
    // The column is written otherwise, so this is the number, under another of its names.
    return computed
  }
  const readsNumber =
    reads === null
      ? /\b(?:_rowid_|oid)\b/i.test(sql)
      : reads.some((one) => isOf(one, schema, table) && one.column === readNumber)
  return readsNumber ? computed : { schema, table, column }
}

function isOf(read: ColumnRead, schema: string, table: string): boolean {
  return folded(read.schema) === folded(schema) && folded(read.table) === folded(table)
}

/** The views that a statement reads. Their names are only asked for when they can matter. */
class Views {
  readonly #db: DatabaseSync
  readonly #sql: string
  readonly #reads: readonly ColumnRead[] | null
  /** The names of all the views of the file, without the case of their letters. */
  #names: ReadonlySet<string> | null = null

  constructor(db: DatabaseSync, sql: string, reads: readonly ColumnRead[] | null) {
    this.#db = db
    this.#sql = sql
    this.#reads = reads
  }

  /**
   * The view that a column of a table was read through, `computed` when it may come from one, or null
   * when it does not.
   */
  sourceOf(name: string, schema: string, table: string): Source | null {
    const reads = this.#reads
    if (reads === null) {
      return this.#mayBeInText() ? computed : null
    }
    const own = reads.filter((read) => isOf(read, schema, table))
    if (own.length > 0 && own.every(({ via }) => via === null)) {
      return null
    }
    // A `WITH` query can be the one of the statement or of a view: SQLite only gives its name.
    const inViews = reads.filter((read) => this.#isView(read.table))
    if (inViews.length === 0 && !own.some(({ via }) => this.#isView(via))) {
      return null
    }
    const outer = inViews.filter(({ via }) => via === null)
    const views = new Set(outer.map((read) => folded(`${read.schema}.${read.table}`)))
    const read = outer.find(({ column }) => folded(column) === folded(name))
    return views.size !== 1 || read === undefined || own.some(({ via }) => via === null)
      ? computed
      : { schema: read.schema, table: read.table, column: read.column }
  }

  #isView(name: string | null): boolean {
    return name !== null && this.#all().has(folded(name))
  }

  #all(): ReadonlySet<string> {
    this.#names ??= new Set(
      this.#db
        .prepare("SELECT name FROM pragma_table_list WHERE type = 'view'")
        .all()
        .map(({ name }) => folded(String(name))),
    )
    return this.#names
  }

  /** Whether the text has the name of a view, or could have it in another form. */
  #mayBeInText(): boolean {
    const text = folded(this.#sql)
    return [...this.#all()].some((name) => /["`\]]/.test(name) || text.includes(name))
  }
}
