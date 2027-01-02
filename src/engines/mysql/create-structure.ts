// How MySQL and MariaDB change their tables: what the forms offer, the SQL of each change, and what to
// say before it runs. Neither can undo a change, so each one is a single statement.
import {
  type Connection,
  type ConstraintKind,
  type ExpectedText,
  type ForeignKeyAction,
  type MissingOffer,
  type NewColumn,
  type NewConstraint,
  type NewIndex,
  RefusedError,
  type RelationRef,
  type ServerInfo,
  type StructureChange,
  type StructureOffers,
  type StructureOptions,
  type StructureRules,
  type TableParts,
} from "../../core/index.ts"
import { keepsChecks } from "./catalog-snapshot.ts"
import type { CatalogSource } from "./catalog-texts.ts"
import { quoteLiteral } from "./literal.ts"
import {
  type ColumnChange,
  ColumnWriter,
  conversionOf,
  newColumnSql,
  noComputedNotNull,
  typed,
} from "./structure-column.ts"
import {
  type Ask,
  chooseNames,
  columnsIn,
  constraintName,
  indexName,
  isTable,
} from "./structure-names.ts"
import { inUseOf, waitsInInnodb } from "./structure-waits.ts"

/** The statement of a change, and what to say of it. */
interface Draft {
  readonly sql: string
  /** Whether it writes values or definitions, which a server that is not strict cuts to fit. */
  readonly isStrict: boolean
  readonly unchanged: ExpectedText | null
  readonly losses: readonly string[]
  readonly warnings: readonly string[]
}

/** A statement that writes no value. */
function plainDraft(
  sql: string,
  losses: readonly string[] = [],
  warnings: readonly string[] = [],
): Draft {
  return { sql, isStrict: false, unchanged: null, losses, warnings }
}

/** One that does, or that defines what stores them. */
function strictDraft(
  sql: string,
  warnings: readonly string[] = [],
  losses: readonly string[] = [],
  unchanged: ExpectedText | null = null,
): Draft {
  return { sql, isStrict: true, unchanged, losses, warnings }
}

/** What only some versions have. */
interface Features {
  readonly checks: boolean
  /** Whether an index can have an expression. */
  readonly indexExpressions: boolean
  /** Whether `DESC` counts in an index: older servers read it and ignore it. */
  readonly descendingKeys: boolean
  /** Whether a column can be renamed without its definition. */
  readonly columnNames: boolean
}

function featuresOf(server: ServerInfo, isMariaDb: boolean): Features {
  const { versionNumber } = server
  return isMariaDb
    ? {
        checks: keepsChecks(server, isMariaDb),
        indexExpressions: false,
        descendingKeys: versionNumber >= 100_801,
        columnNames: versionNumber >= 100_502,
      }
    : {
        // 8.0.16 has checks, and only 8.0.19 has `DROP CONSTRAINT`.
        checks: versionNumber >= 80_019,
        indexExpressions: versionNumber >= 80_013,
        descendingKeys: versionNumber >= 80_001,
        columnNames: versionNumber >= 80_003,
      }
}

/** What the forms do not have, each in a sentence that also refuses it. */
function sentencesOf(isMariaDb: boolean) {
  const product = isMariaDb ? "MariaDB" : "MySQL"
  return {
    conditions: `${product} has no index on a part of the rows.`,
    expressions: isMariaDb
      ? "MariaDB has no index on an expression."
      : "An index on an expression needs MySQL 8.0.13 or later.",
    methods: `${product} chooses the method of an index.`,
    checks: isMariaDb
      ? "A check needs MariaDB 10.3.10 or later: an older one may not show it."
      : "A check needs MySQL 8.0.19 or later: an older one ignores it, or cannot drop it.",
    setDefault: `${product} cannot set the default of a column when the row that it references goes.`,
    primaryNames: `${product} calls every primary key PRIMARY.`,
    numbered: `${product} only numbers a column that is a key: a unique constraint is added with it.`,
    always: `${product} always accepts a number of yours in a column that it numbers.`,
    conversions: `${product} converts the values in its own way.`,
  }
}

const actionWords: Readonly<Record<ForeignKeyAction, string>> = {
  "no-action": "NO ACTION",
  restrict: "RESTRICT",
  cascade: "CASCADE",
  "set-null": "SET NULL",
  "set-default": "SET DEFAULT",
}

/** How long a change waits for a table, in seconds. Those who come after it wait behind it. */
const longestWait = 5

/** Creates `Engine.structure` of one of the two servers. */
export function createStructure(source: CatalogSource): StructureRules {
  const { dialect, isMariaDb } = source
  const { quoteIdentifier, relationName } = dialect
  const sentences = sentencesOf(isMariaDb)

  function offers(server: ServerInfo): StructureOffers {
    const { checks, indexExpressions } = featuresOf(server, isMariaDb)
    const missing: MissingOffer[] = [
      { form: "new-column", sentence: sentences.numbered },
      { form: "change-column", sentence: sentences.conversions },
      { form: "index", sentence: sentences.conditions },
      { form: "primary-key", sentence: sentences.primaryNames },
      { form: "foreign-key", sentence: sentences.setDefault },
    ]
    if (isMariaDb) {
      missing.push({ form: "new-column", sentence: noComputedNotNull })
    }
    if (!indexExpressions) {
      missing.push({ form: "index", sentence: sentences.expressions })
    }
    if (!checks) {
      missing.push({ form: "check", sentence: sentences.checks })
    }
    return {
      types: [
        ...["bigint", "int", "smallint", "tinyint", "bigint unsigned", "int unsigned"],
        ...["decimal(10,2)", "double", "float", "boolean", "varchar(255)", "char(1)", "text"],
        ...["mediumtext", "longtext", "enum('a','b')", "json", "date", "datetime", "datetime(6)"],
        ...["timestamp", "time", "year", "binary(16)", "varbinary(255)", "blob", "longblob"],
        ...(isMariaDb && server.versionNumber >= 100_700 ? ["uuid", "inet6"] : []),
      ],
      identities: ["by-default"],
      computedColumns: true,
      conversions: false,
      constraints: checks
        ? ["primary-key", "unique", "check", "foreign-key"]
        : ["primary-key", "unique", "foreign-key"],
      foreignKeyActions: ["no-action", "restrict", "cascade", "set-null"],
      indexMethods: [],
      indexExpressions,
      indexConditions: false,
      missing,
    }
  }

  /** One `ALTER TABLE`, with a part on each line. */
  function alter(relation: RelationRef, parts: readonly string[]): string {
    return `ALTER TABLE ${relationName(relation)}\n  ${parts.join(",\n  ")}`
  }

  const listOf = (columns: readonly string[]) => `(${columns.map(quoteIdentifier).join(", ")})`

  /** What to say when a change stops the others from writing. */
  const blocks = (relation: RelationRef, until: string) =>
    `Nobody can write in ${relationName(relation)} ${until}.`

  /** The same for a change that InnoDB makes while others write. */
  const blocksOldEngine = (table: TableParts | null, relation: RelationRef, until: string) =>
    (table?.relation.withoutRollback ?? null) === null ? [] : [blocks(relation, until)]

  function newColumn(column: NewColumn): string {
    if (column.identity === "always") {
      throw new RefusedError(sentences.always)
    }
    return newColumnSql(column, source)
  }

  function constraintSql(name: string, constraint: NewConstraint, features: Features): string {
    const start = `CONSTRAINT ${quoteIdentifier(name)}`
    switch (constraint.kind) {
      case "primary-key":
        if (constraint.name !== null) {
          throw new RefusedError(`${sentences.primaryNames} Leave its name empty.`)
        }
        return `PRIMARY KEY ${listOf(constraint.columns)}`
      case "unique":
        return `${start} UNIQUE ${listOf(constraint.columns)}`
      case "check":
        if (!features.checks) {
          throw new RefusedError(sentences.checks)
        }
        return `${start} CHECK (${typed(constraint.condition, "the condition of the check", dialect)})`
      case "foreign-key": {
        const { columns, to, referencedColumns, onUpdate, onDelete } = constraint
        if (onUpdate === "set-default" || onDelete === "set-default") {
          // Both accept it. They refuse the delete afterwards, or forget what was asked.
          throw new RefusedError(sentences.setDefault)
        }
        return (
          `${start} FOREIGN KEY ${listOf(columns)} REFERENCES ${relationName(to)} ${listOf(referencedColumns)}` +
          (onUpdate === "no-action" ? "" : ` ON UPDATE ${actionWords[onUpdate]}`) +
          (onDelete === "no-action" ? "" : ` ON DELETE ${actionWords[onDelete]}`)
        )
      }
    }
  }

  /** The SQL of some constraints, each with its name. `columns` are all those of the table. */
  async function constraintsSql(
    relation: RelationRef,
    constraints: readonly NewConstraint[],
    columns: readonly string[],
    features: Features,
    ask: Ask,
  ): Promise<readonly string[]> {
    const wanted = constraints.map((one) => constraintName(relation.name, one, columns, dialect))
    const names = await chooseNames(ask, relation, wanted)
    return constraints.map((one, index) => constraintSql(names[index] ?? "", one, features))
  }

  async function addIndex(
    relation: RelationRef,
    index: NewIndex,
    table: TableParts | null,
    features: Features,
    ask: Ask,
  ): Promise<Draft> {
    if (index.condition !== null) {
      throw new RefusedError(sentences.conditions)
    }
    if (index.method !== null) {
      throw new RefusedError(sentences.methods)
    }
    const keys = index.keys.map(({ kind, text, descending }) => {
      if (kind === "expression" && !features.indexExpressions) {
        throw new RefusedError(sentences.expressions)
      }
      const key =
        kind === "column"
          ? quoteIdentifier(text)
          : `(${typed(text, "the expression of the index", dialect)})`
      return descending ? `${key} DESC` : key
    })
    const [name = ""] = await chooseNames(ask, relation, [indexName(relation.name, index)])
    const ignoresOrder = !features.descendingKeys && index.keys.some((key) => key.descending)
    return strictDraft(
      `CREATE ${index.unique ? "UNIQUE " : ""}INDEX ${quoteIdentifier(name)}
  ON ${relationName(relation)} (${keys.join(", ")})`,
      [
        ...blocksOldEngine(table, relation, "until the index is built"),
        ...(ignoresOrder ? ["This version of the server ignores DESC in an index."] : []),
      ],
    )
  }

  async function addConstraint(
    relation: RelationRef,
    constraint: NewConstraint,
    table: TableParts | null,
    features: Features,
    ask: Ask,
  ): Promise<Draft> {
    const { kind } = constraint
    const storage = table?.relation.withoutRollback ?? null
    if (kind === "foreign-key" && storage !== null) {
      // The server would answer that it is done.
      throw new RefusedError(
        `${relationName(relation)} is stored by ${storage}, which ignores foreign keys. Change it to InnoDB first, in SQL.`,
      )
    }
    const columns = (table?.relation.columns ?? []).map(({ name }) => name)
    const parts = await constraintsSql(relation, [constraint], columns, features, ask)
    return strictDraft(
      alter(
        relation,
        parts.map((part) => `ADD ${part}`),
      ),
      kind === "check" || kind === "foreign-key"
        ? [blocks(relation, "while its rows are checked")]
        : blocksOldEngine(table, relation, "until its index is built"),
    )
  }

  async function dropConstraint(
    relation: RelationRef,
    name: string,
    of: ConstraintKind,
    features: Features,
    writer: ColumnWriter,
  ): Promise<Draft> {
    const quoted = quoteIdentifier(name)
    const dropped = (part: string, loss: string) => plainDraft(alter(relation, [part]), [loss])
    switch (of) {
      case "primary-key":
        return dropped("DROP PRIMARY KEY", "The primary key is dropped, with its index.")
      case "unique":
        return dropped(
          `DROP INDEX ${quoted}`,
          `The unique constraint ${name} is dropped, with its index.`,
        )
      case "foreign-key":
        return dropped(`DROP FOREIGN KEY ${quoted}`, `The foreign key ${name} is dropped.`)
      case "check": {
        if (!features.checks) {
          throw new RefusedError(sentences.checks)
        }
        // A check that MariaDB keeps in a column has the name of the column, and no statement drops it.
        const loss = `The check ${name} is dropped.`
        const change =
          isMariaDb && !(await writer.hasTableCheck(name)) ? await writer.withoutCheck(name) : null
        return change === null
          ? dropped(`DROP CONSTRAINT ${quoted}`, loss)
          : modified(relation, change, [], [loss])
      }
    }
  }

  /** A column that receives another definition. */
  function modified(
    relation: RelationRef,
    { sql, unchanged }: ColumnChange,
    warnings: readonly string[],
    losses: readonly string[] = [],
  ): Draft {
    return strictDraft(alter(relation, [sql]), warnings, losses, unchanged)
  }

  async function changeColumn(
    change: StructureChange & { readonly kind: "change-column" },
    table: TableParts | null,
    features: Features,
    writer: ColumnWriter,
  ): Promise<Draft> {
    const { relation, column: name, to } = change
    if (to.convertWith !== null) {
      throw new RefusedError(sentences.conversions)
    }
    const isSame = to.type === null && to.nullable === null && to.defaultValue === null
    if (isSame && to.name === null) {
      throw new RefusedError(`Nothing changes in ${name}. Change one of its fields first.`)
    }
    const warnings = to.name === null ? [] : [usersOf(name)]
    if (isSame && to.name !== null && features.columnNames) {
      const part = `RENAME COLUMN ${quoteIdentifier(name)} TO ${quoteIdentifier(to.name)}`
      return plainDraft(alter(relation, [part]), [], warnings)
    }
    const written = await writer.change(name, to)
    const column = table?.relation.columns.find((one) => one.name === name)
    if (to.type === null || column === undefined) {
      return modified(relation, written, warnings)
    }
    const conversion = conversionOf(column, to.type, isMariaDb)
    return modified(
      relation,
      written,
      [blocks(relation, "while its rows are converted"), ...conversion.warnings, ...warnings],
      conversion.losses,
    )
  }

  async function dropColumn(
    relation: RelationRef,
    column: string,
    table: TableParts | null,
    ask: Ask,
  ): Promise<Draft> {
    const indexes = new Map<string, (string | null)[]>()
    for (const [index, part = null] of await ask(indexesSql(relation))) {
      const parts = indexes.get(index ?? "") ?? []
      parts.push(part)
      indexes.set(index ?? "", parts)
    }
    const shared: string[] = []
    const losses = [`The column ${column} is dropped, with its value in ${rowsOf(table)}.`]
    for (const [index, parts] of indexes) {
      const named = index === "PRIMARY" ? "primary key" : `index ${index}`
      if (!parts.includes(column)) {
        continue
      }
      if (parts.length > 1) {
        shared.push(`the ${named}`)
      } else {
        losses.push(`The ${named} goes with it.`)
      }
    }
    if (shared.length > 0) {
      // The server would leave the other columns in the index, which makes a unique one stricter.
      throw new RefusedError(
        `Drop ${shared.join(" and ")} first: ${shared.length === 1 ? "it has" : "they have"} the column ${column} and others.`,
      )
    }
    const columns = (table?.relation.columns ?? []).map(({ name }) => name)
    for (const { name, definition } of table?.detail.checks ?? []) {
      const used = columnsIn(definition, columns, dialect)
      if (used.length === 1 && used[0] === column) {
        losses.push(`The check ${name} goes with it.`)
      }
    }
    const part = `DROP COLUMN ${quoteIdentifier(column)}`
    return plainDraft(alter(relation, [part]), losses, [usersOf(column)])
  }

  async function draftOf(
    connection: Connection,
    change: StructureChange,
    table: TableParts | null,
    ask: Ask,
  ): Promise<Draft> {
    const { relation } = change
    const features = featuresOf(connection.server, isMariaDb)
    const writer = new ColumnWriter(relation, source, connection.server, ask)
    switch (change.kind) {
      case "create-table": {
        const { columns } = change
        const keys = keysOfNumbered(columns, change.constraints)
        const constraints = [...change.constraints, ...keys]
        const names = columns.map(({ name }) => name)
        const parts = [
          ...columns.map(newColumn),
          ...(await constraintsSql(relation, constraints, names, features, ask)),
        ]
        return strictDraft(`CREATE TABLE ${relationName(relation)} (\n  ${parts.join(",\n  ")}\n)`)
      }
      case "rename-table": {
        // Without its schema, the new name would be one of the current database.
        const name = relationName({ schema: relation.schema, name: change.name })
        return plainDraft(alter(relation, [`RENAME TO ${name}`]), [], [usersOf(relation.name)])
      }
      case "drop-table": {
        const name = relationName(relation)
        return plainDraft(`DROP TABLE ${name}`, [
          `The table ${name} is dropped, with ${rowsOf(table)}.`,
        ])
      }
      case "add-column": {
        const { column } = change
        const keys = await constraintsSql(
          relation,
          keysOfNumbered([column], []),
          [column.name],
          features,
          ask,
        )
        const isWritten = column.identity !== null || column.expression !== null
        const until = "while its rows are written again"
        return strictDraft(
          alter(relation, [`ADD COLUMN ${newColumn(column)}`, ...keys.map((key) => `ADD ${key}`)]),
          isWritten ? [blocks(relation, until)] : blocksOldEngine(table, relation, until),
        )
      }
      case "change-column":
        return changeColumn(change, table, features, writer)
      case "drop-column":
        return dropColumn(relation, change.column, table, ask)
      case "add-index":
        return addIndex(relation, change.index, table, features, ask)
      case "drop-index":
        return plainDraft(
          `DROP INDEX ${quoteIdentifier(change.name)}\n  ON ${relationName(relation)}`,
          [`The index ${change.name} is dropped.`],
        )
      case "add-constraint":
        return addConstraint(relation, change.constraint, table, features, ask)
      case "drop-constraint":
        return dropConstraint(relation, change.name, change.of, features, writer)
    }
  }

  return {
    offers,
    plan: async (connection, change, table, options: StructureOptions = {}) => {
      const { signal } = options
      const ask: Ask = async (sql) => (await connection.execute(sql, [], { signal })).rows
      const { sql, isStrict, unchanged, losses, warnings } = await draftOf(
        connection,
        change,
        table,
        ask,
      )
      const limits = waitsInInnodb(change, table, source)
        ? ["lock_wait_timeout", "innodb_lock_wait_timeout"]
        : ["lock_wait_timeout"]
      const { before, after } = await settingsFor(limits, isStrict, ask)
      return {
        before,
        statements: [{ sql, changes: true }],
        check: null,
        after,
        transaction: false,
        unchanged,
        losses,
        warnings,
        inUse: inUseOf(change, table, source),
      }
    },
  }
}

/**
 * What a session needs for a change, and what puts it back as it was. `limits` are the variables that
 * limit a wait. That of InnoDB is only read when it is needed: a server without InnoDB does not have it.
 */
async function settingsFor(
  limits: readonly string[],
  isStrict: boolean,
  ask: Ask,
): Promise<{ readonly before: readonly string[]; readonly after: readonly string[] }> {
  const variables = ["sql_mode", ...limits].map((name) => `@@SESSION.${name}`)
  const [row] = await ask(`SELECT ${variables.join(", ")}`)
  const mode = row?.[0] ?? ""
  const before: string[] = []
  const after: string[] = []
  for (const [index, name] of limits.entries()) {
    const wait = Number(row?.[index + 1] ?? 0)
    if (wait > longestWait) {
      before.push(`SET SESSION ${name} = ${longestWait}`)
      after.push(`SET SESSION ${name} = ${wait}`)
    }
  }
  // For a change of table, one of the two modes is as strict as the other, whatever stores it.
  if (isStrict && !/\bSTRICT_(?:ALL|TRANS)_TABLES\b/.test(mode)) {
    const strict = mode === "" ? "STRICT_ALL_TABLES" : `${mode},STRICT_ALL_TABLES`
    before.push(`SET SESSION sql_mode = ${quoteLiteral(strict)}`)
    after.push(`SET SESSION sql_mode = ${quoteLiteral(mode)}`)
  }
  return { before, after }
}

/** The index of each part, in the order of the index. The column is null for an expression. */
function indexesSql(relation: RelationRef): string {
  return `
SELECT index_name, column_name FROM information_schema.statistics
WHERE ${isTable(relation)}
ORDER BY index_name, seq_in_index`
}

/** The keys to add for the columns that the server numbers and that start none. */
function keysOfNumbered(
  columns: readonly NewColumn[],
  constraints: readonly NewConstraint[],
): readonly NewConstraint[] {
  const starts = new Set<string>()
  for (const constraint of constraints) {
    if (constraint.kind === "primary-key" || constraint.kind === "unique") {
      starts.add(constraint.columns[0] ?? "")
    }
  }
  return columns
    .filter(({ name, identity }) => identity !== null && !starts.has(name))
    .map(({ name }): NewConstraint => ({ kind: "unique", name: null, columns: [name] }))
}

/** How many rows a table has, in words. */
function rowsOf(table: TableParts | null): string {
  const count = table?.relation.estimatedRows ?? 0
  if (count < 1) {
    return "all its rows"
  }
  // As in the Schema panel. From 999,500 on, thousands would be rounded to `1000k`.
  const text =
    count >= 999_500
      ? `${(count / 1e6).toFixed(1)}M`
      : count >= 1000
        ? `${(count / 1000).toFixed(1)}k`
        : String(Math.round(count))
  return `about ${text} ${text === "1" ? "row" : "rows"}`
}

/** What does not follow a name that changes or goes, without an error until it runs. */
function usersOf(name: string): string {
  return `Views, triggers and programs that use the name ${name} have to be changed.`
}
