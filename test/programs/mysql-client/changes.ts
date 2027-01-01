// Prints the SQL of the change queue of MySQL and MariaDB, without a server: what writes a row, looks
// at it again and reads it back, and which names of a query stand for another one.
import type {
  Change,
  ChangeCatalog,
  ChangeStatement,
  Column,
  Relation,
} from "../../../src/core/index.ts"
import { mariadbChanges } from "../../../src/engines/mariadb/changes.ts"
import { mysqlChanges } from "../../../src/engines/mysql/changes.ts"
import { readSources } from "../../../src/engines/mysql/client/sources.ts"
import { commits } from "../../../src/engines/mysql/commits.ts"
import { keyAfter } from "../../../src/engines/mysql/create-changes.ts"
import { mysqlDialect } from "../../../src/engines/mysql/dialect.ts"
import { typeNumberOf } from "../../../src/engines/mysql/type-numbers.ts"

export const expected = [
  "INSERT INTO shop.things (name, `order`) VALUES (?, DEFAULT) [it's]",
  "INSERT INTO shop.things () VALUES () []",
  "UPDATE shop.things SET name = ?, price = ? WHERE id = ? AND CONVERT(name USING utf8mb4) <=> CAST(? AS BINARY) AND price IS NULL [b, 0.1, 1, a]",
  "DELETE FROM shop.things WHERE id = ? AND price <=> ? [2, 0.10000000149011612]",
  "DELETE FROM shop.logs WHERE id = ? [3]",
  "shown: INSERT INTO shop.things (name, `order`) VALUES ('it''s', DEFAULT)",
  "warning: These changes are not all-or-nothing: Aria cannot undo what it wrote in shop.logs. If one of them fails, those already written there stay.",
  "compared: SELECT IF(CONVERT(name USING utf8mb4) <=> CAST(? AS BINARY), 't', 'f'), IF(price IS NULL, 't', 'f') FROM shop.things WHERE id = ? LOCK IN SHARE MODE [a, 1]",
  "compared: SELECT 1 FROM shop.logs WHERE id = ? LOCK IN SHARE MODE [3]",
  "read: SELECT * FROM shop.things WHERE id = ? [1]",
  "keys: id=8, none, id=1, none, id=9",
  "commits: true, false, true, false",
  "sources: c, q inside SELECT 1",
]

function column(name: string, type: string, isNumbered = false): Column {
  return {
    number: name.length,
    name,
    typeOid: typeNumberOf(type) ?? 0,
    typeName: type,
    nullable: true,
    defaultValue: null,
    identity: isNumbered ? "by-default" : null,
    generated: false,
  }
}

function table(name: string, columns: readonly Column[], withoutRollback: string | null): Relation {
  return {
    oid: name.length,
    kind: "table",
    estimatedRows: null,
    columns,
    primaryKey: { name: "PRIMARY", columns: ["id"] },
    uniqueKeys: [],
    rowSecurity: { enabled: false, forced: false, policies: [] },
    schema: "shop",
    name,
    withoutRollback,
  }
}

const things = { schema: "shop", name: "things" }

const catalog: ChangeCatalog = {
  relations: [
    table(
      "things",
      [
        column("id", "int", true),
        column("name", "varchar(20)"),
        column("price", "float"),
        column("order", "int"),
      ],
      null,
    ),
    table("logs", [column("id", "int")], "Aria"),
  ],
  foreignKeys: [],
}

const changes: readonly Change[] = [
  {
    kind: "delete",
    id: "log",
    relation: { schema: "shop", name: "logs" },
    key: [{ column: "id", value: "3" }],
    original: [],
  },
  {
    kind: "insert",
    id: "add",
    relation: things,
    values: [
      { column: "name", to: { kind: "value", value: "it's" } },
      { column: "order", to: { kind: "default" } },
    ],
  },
  { kind: "insert", id: "empty", relation: things, values: [] },
  {
    kind: "update",
    id: "edit",
    relation: things,
    key: [{ column: "id", value: "1" }],
    edits: [
      { column: "name", from: "a", to: { kind: "value", value: "b" } },
      { column: "price", from: null, to: { kind: "value", value: "0.1" } },
    ],
  },
  {
    kind: "delete",
    id: "remove",
    relation: things,
    key: [{ column: "id", value: "2" }],
    original: [{ column: "price", value: "0.1" }],
  },
]

const oneLine = (sql: string) => sql.replace(/\s+/g, " ")

function printed(sql: string, params: readonly (string | null)[]): string {
  return `${oneLine(sql)} [${params.map((value) => value ?? "null").join(", ")}]`
}

function keyOf(statement: ChangeStatement, all: readonly Change[], lastId: string | null): string {
  const key = keyAfter(statement, all, catalog, lastId)
  return key === null ? "none" : key.map((one) => `${one.column}=${one.value}`).join()
}

/** Prints the statements. */
export function run(): void {
  for (const { buildChangeSet, buildComparison, buildReading } of [mysqlChanges, mariadbChanges]) {
    const { statements, warnings } = buildChangeSet(changes, catalog)
    for (const { sql, params } of statements) {
      console.log(printed(sql, params))
    }
    console.log(`shown: ${oneLine(statements[0]?.display ?? "")}`)
    for (const warning of warnings) {
      console.log(`warning: ${warning}`)
    }
    for (const statement of statements) {
      if (statement.changeIds.includes("edit") || statement.changeIds.includes("log")) {
        const { sql, params } = buildComparison(statement, catalog)
        console.log(`compared: ${printed(sql, params)}`)
      }
    }
    const reading = buildReading(things, [{ column: "id", value: "1" }], catalog)
    console.log(`read: ${printed(reading.sql, reading.params)}`)
  }
  const { statements } = mysqlChanges.buildChangeSet(changes, catalog)
  const [add, , edit] = statements
  if (add !== undefined && edit !== undefined) {
    const moved = (value: string | null): readonly Change[] => [
      {
        kind: "update",
        id: "edit",
        relation: things,
        key: [{ column: "id", value: "1" }],
        edits: [
          {
            column: "id",
            from: "1",
            to: value === null ? { kind: "default" } : { kind: "value", value },
          },
        ],
      },
    ]
    console.log(
      `keys: ${[
        keyOf(add, changes, "8"),
        keyOf(add, changes, null),
        keyOf(edit, changes, null),
        keyOf(edit, moved(null), null),
        keyOf(edit, moved("9"), null),
      ].join(", ")}`,
    )
  }
  const committing = [
    commits("ddl", "DROP TABLE a"),
    commits("ddl", "CREATE TEMPORARY TABLE a (b INT)"),
    commits("other", "LOCK TABLES a READ"),
    commits("update", "UPDATE a SET b = 1"),
  ]
  console.log(`commits: ${committing.join(", ")}`)
  const sources = readSources("SELECT * FROM (SELECT 1) AS `Q` WHERE 1 IN (SELECT 2)", mysqlDialect)
  const named = readSources("WITH c AS (SELECT 1) SELECT * FROM c", mysqlDialect)
  const names: string[] = []
  for (const found of [named, sources]) {
    if (found !== null) {
      for (const name of found.derived) {
        names.push(name)
      }
    }
  }
  console.log(`sources: ${names.join(", ")} inside ${sources?.inner}`)
}
