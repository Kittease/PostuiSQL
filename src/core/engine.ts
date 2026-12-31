import type {
  Change,
  ChangeCatalog,
  ChangeSet,
  ChangeStatement,
  ComparisonQuery,
} from "./change.ts"
import type { ServerInfo } from "./connection.ts"
import type { Dialect } from "./dialect.ts"
import { RefusedError } from "./errors.ts"
import type { TypeDefinition } from "./type-definition.ts"
import type { TypeRegistry } from "./type-registry.ts"
import { visible } from "./visible.ts"

/** What the interface has to hide or to say differently, because not every engine can do it. */
export interface Capabilities {
  /** Whether relations are in schemas. When false, their names are written without one. */
  readonly schemas: boolean
  /** Whether `:db` can go to another database of the server. */
  readonly databases: boolean
  /** Whether the engine itself can refuse every write, whatever is typed. */
  readonly readOnly: boolean
  /**
   * What `:explain` can run: `plan` only plans a statement, `measure-reads` also measures those that
   * write nothing, and `measure` also those that write, and undoes them.
   */
  readonly explain: "plan" | "measure-reads" | "measure"
}

/**
 * A database system, as the interface and the CLI know it. They ask it what differs from one system
 * to another, and never compare its id or its name.
 *
 * Pass it whole, and never compare two of them with `===`: the native build may copy one.
 */
export interface Engine {
  /** What a profile calls it, such as `postgresql`. */
  readonly id: string
  /** For messages, such as `PostgreSQL`. */
  readonly name: string
  readonly capabilities: Capabilities
  /** The types of a database: the built-in ones, and those of `Connection.types`. */
  readonly types: (definitions: readonly TypeDefinition[]) => TypeRegistry
  /** How its SQL is written. */
  readonly dialect: Dialect
  /** The name and the version of a server, such as `PostgreSQL 18.1`, as the server wrote it. */
  readonly describeServer: (server: ServerInfo) => string
  /**
   * The statements that write the queued changes, in the order to run them. Throws a `RefusedError`
   * when a change does not say which row it is about.
   */
  readonly buildChanges: (changes: readonly Change[], catalog: ChangeCatalog) => ChangeSet
  /**
   * The query that explains why a statement of `buildChanges` matched no row. It returns no row when
   * the key is gone. Otherwise its row has one boolean for each of `statement.original`, in the same
   * order: whether the column still has that value, compared as the statement does.
   */
  readonly buildComparison: (statement: ChangeStatement, catalog: ChangeCatalog) => ComparisonQuery
}

/** The engine of a target that names none. */
export const defaultEngineId = "postgresql"

/**
 * Finds an engine by its id, whatever the order of the list. Throws a `RefusedError` that names the
 * id when the list does not have it: another engine must never take its place.
 */
export function findEngine(engines: readonly Engine[], id: string): Engine {
  const engine = engines.find((one) => one.id === id)
  if (engine === undefined) {
    const known = engines.map((one) => one.id).sort()
    throw new RefusedError(
      `PostuiSQL does not know the engine "${visible(id)}". Use one of these: ${known.join(", ")}.`,
    )
  }
  return engine
}
