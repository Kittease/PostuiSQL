// The catalog of the database a connection is on, read once and kept until it is refreshed. How to
// read it is given by the engine.
import type { CatalogSnapshot, ForeignKey, RelationDetail, RelationRef } from "../core/catalog.ts"
import type { Connection } from "../core/connection.ts"
import type { CatalogService } from "../core/services.ts"
import { relationKey } from "./relations.ts"

/** What was read on one connection. */
interface CachedCatalog {
  snapshot: CatalogSnapshot | null
  /** The last read of the snapshot that is not over. */
  loading: Promise<CatalogSnapshot> | null
  /** How many reads of the snapshot were started. */
  reads: number
  /** By `relationKey`. Replaced with the snapshot, so a read that ends later is forgotten. */
  details: Map<string, Promise<RelationDetail>>
}

/** How an engine reads the catalog of a connection. It keeps nothing: each call asks the server. */
export interface CatalogReader {
  readonly databases: (connection: Connection) => Promise<readonly string[]>
  /** Schemas of the system included. */
  readonly snapshot: (connection: Connection) => Promise<CatalogSnapshot>
  /** Rejects when the relation does not exist, as `ddl` does. */
  readonly detail: (connection: Connection, relation: RelationRef) => Promise<RelationDetail>
  readonly ddl: (connection: Connection, relation: RelationRef) => Promise<string>
}

/** Creates the service that reads the catalog from the server with `reader`, and keeps it. */
export function createCatalogService(reader: CatalogReader): CatalogService {
  return new ServerCatalog(reader)
}

class ServerCatalog implements CatalogService {
  readonly #reader: CatalogReader
  /** Weak, so that the catalog of a connection goes away with it. */
  readonly #cache = new WeakMap<Connection, CachedCatalog>()

  constructor(reader: CatalogReader) {
    this.#reader = reader
  }

  async databases(connection: Connection): Promise<readonly string[]> {
    return this.#reader.databases(connection)
  }

  async snapshot(connection: Connection): Promise<CatalogSnapshot> {
    const cached = this.#cached(connection)
    return cached.snapshot ?? cached.loading ?? this.refresh(connection)
  }

  /** When it fails, what was read before is kept. */
  async refresh(connection: Connection): Promise<CatalogSnapshot> {
    const cached = this.#cached(connection)
    // Never shares a read already sent: it may have missed what the caller just created.
    cached.reads++
    const read = cached.reads
    const loading = this.#reader.snapshot(connection)
    cached.loading = loading
    try {
      const snapshot = await loading
      // An earlier read can end after a later one, which knows more.
      if (cached.reads === read) {
        cached.snapshot = snapshot
        cached.details = new Map()
      }
      return snapshot
    } finally {
      if (cached.reads === read) {
        cached.loading = null
      }
    }
  }

  async detail(connection: Connection, relation: RelationRef): Promise<RelationDetail> {
    const { details } = this.#cached(connection)
    const key = relationKey(relation)
    const known = details.get(key)
    if (known !== undefined) {
      return known
    }
    const loading = this.#reader.detail(connection, relation)
    details.set(key, loading)
    try {
      return await loading
    } catch (error) {
      details.delete(key)
      throw error
    }
  }

  async ddl(connection: Connection, relation: RelationRef): Promise<string> {
    return this.#reader.ddl(connection, relation)
  }

  /** A closed connection has nothing cached: reading again tells why it is closed. */
  #cached(connection: Connection): CachedCatalog {
    const known = this.#cache.get(connection)
    if (known !== undefined && !connection.closed) {
      return known
    }
    const cached: CachedCatalog = { snapshot: null, loading: null, reads: 0, details: new Map() }
    this.#cache.set(connection, cached)
    return cached
  }
}

/** The snapshot without the schemas of the system and what they hold. */
export function withoutSystemSchemas(snapshot: CatalogSnapshot): CatalogSnapshot {
  const schemas = snapshot.schemas.filter((schema) => !schema.system)
  const names = new Set(schemas.map((schema) => schema.name))
  return {
    database: snapshot.database,
    schemas,
    relations: snapshot.relations.filter((relation) => names.has(relation.schema)),
    foreignKeys: snapshot.foreignKeys.filter(({ from }) => names.has(from.schema)),
    enums: snapshot.enums.filter((type) => names.has(type.schema)),
    searchPath: snapshot.searchPath.filter((schema) => names.has(schema)),
  }
}

/** The foreign keys of a relation, by direction. One from a relation to itself is in both. */
export interface RelationForeignKeys {
  /** Those the relation holds. */
  readonly outgoing: readonly ForeignKey[]
  /** Those of the relations that point to it. */
  readonly incoming: readonly ForeignKey[]
}

/** Finds the foreign keys that start from a relation and those that point to it. */
export function foreignKeysOf(
  snapshot: CatalogSnapshot,
  relation: RelationRef,
): RelationForeignKeys {
  const isRelation = (ref: RelationRef) =>
    ref.schema === relation.schema && ref.name === relation.name
  return {
    outgoing: snapshot.foreignKeys.filter(({ from }) => isRelation(from)),
    incoming: snapshot.foreignKeys.filter(({ to }) => isRelation(to)),
  }
}
