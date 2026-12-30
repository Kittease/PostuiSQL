import type { CatalogSnapshot, ForeignKey, RelationDetail, RelationRef } from "../catalog.ts"
import type { Connection } from "../connection.ts"
import { ConnectionError, PgError } from "../errors.ts"
import type { CatalogService } from "../services.ts"
import { FakeConnection } from "./connection.ts"
import type { FakeDatabase, FakeTable } from "./database.ts"
import { Gate } from "./gate.ts"

/** The fake behind a connection. The fake services only work with fake connections. */
export function fakeOf(connection: Connection): FakeConnection {
  if (!(connection instanceof FakeConnection)) {
    throw new Error("The fake services need a connection opened by FakeConnections.")
  }
  if (connection.closed) {
    throw new ConnectionError("closed", "The connection is closed. Connect again.")
  }
  return connection
}

function findTable(database: FakeDatabase, relation: RelationRef): FakeTable {
  const table = database.find(relation.name, relation.schema)
  if (table === null) {
    const message = `relation "${relation.schema}.${relation.name}" does not exist`
    throw new PgError({ severity: "ERROR", code: "42P01", message })
  }
  return table
}

/** Reads the catalog of a `FakeDatabase`. As the real one, sees changes only after `refresh`. */
export class FakeCatalog extends Gate implements CatalogService {
  private readonly databaseNames: () => readonly string[]
  private snapshots = new Map<FakeDatabase, CatalogSnapshot>()

  constructor(databaseNames: () => readonly string[]) {
    super()
    this.databaseNames = databaseNames
  }

  async databases(connection: Connection): Promise<readonly string[]> {
    fakeOf(connection)
    await this.pass()
    return this.databaseNames()
  }

  async snapshot(connection: Connection): Promise<CatalogSnapshot> {
    return this.snapshots.get(fakeOf(connection).database) ?? this.refresh(connection)
  }

  async refresh(connection: Connection): Promise<CatalogSnapshot> {
    const { database } = fakeOf(connection)
    await this.pass()
    const snapshot = database.snapshot()
    this.snapshots.set(database, snapshot)
    return snapshot
  }

  async detail(connection: Connection, relation: RelationRef): Promise<RelationDetail> {
    const { database } = fakeOf(connection)
    await this.pass()
    return findTable(database, relation).detail
  }

  /** Good enough to show. Names are not quoted. */
  async ddl(connection: Connection, ref: RelationRef): Promise<string> {
    const { database } = fakeOf(connection)
    await this.pass()
    const { relation, detail, viewSql } = findTable(database, ref)
    const name = `${relation.schema}.${relation.name}`
    if (viewSql !== null) {
      return `CREATE VIEW ${name} AS\n${viewSql}\n`
    }
    const lines = relation.columns.map((column) => {
      const parts = [column.name, column.typeName]
      if (column.identity !== null) {
        const when = column.identity === "always" ? "ALWAYS" : "BY DEFAULT"
        parts.push(`GENERATED ${when} AS IDENTITY`)
      }
      if (column.defaultValue !== null) {
        parts.push(`DEFAULT ${column.defaultValue}`)
      }
      if (!column.nullable) {
        parts.push("NOT NULL")
      }
      return parts.join(" ")
    })
    if (relation.primaryKey !== null) {
      const { name: key, columns } = relation.primaryKey
      lines.push(`CONSTRAINT ${key} PRIMARY KEY (${columns.join(", ")})`)
    }
    for (const key of relation.uniqueKeys) {
      lines.push(`CONSTRAINT ${key.name} UNIQUE (${key.columns.join(", ")})`)
    }
    const isFrom = ({ from }: ForeignKey) =>
      from.schema === relation.schema && from.name === relation.name
    for (const key of database.foreignKeys.filter(isFrom)) {
      const target = `${key.to.schema}.${key.to.name} (${key.referencedColumns.join(", ")})`
      lines.push(
        `CONSTRAINT ${key.name} FOREIGN KEY (${key.columns.join(", ")}) REFERENCES ${target}`,
      )
    }
    // The indexes behind the keys come with their constraints.
    const indexes = detail.indexes.filter((index) => !index.unique)
    return [
      `CREATE TABLE ${name} (\n  ${lines.join(",\n  ")}\n);`,
      ...indexes.map((index) => `${index.definition};`),
      "",
    ].join("\n")
  }
}
