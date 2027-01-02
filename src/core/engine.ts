import type { AdminRules } from "./admin.ts"
import type { BackupService } from "./backup.ts"
import type { Policy, RelationRef, RowSecurity } from "./catalog.ts"
import type {
  Change,
  ChangeCatalog,
  ChangeSet,
  ChangeStatement,
  ComparisonQuery,
} from "./change.ts"
import type { Connection, ConnectionTarget, ServerInfo } from "./connection.ts"
import type { Dialect } from "./dialect.ts"
import { RefusedError } from "./errors.ts"
import type { ReadPlan, ReadPlanOptions } from "./plan.ts"
import type { ProfileRules } from "./profile-rules.ts"
import type { CatalogService, ConnectionService, DataService, FoundPassword } from "./services.ts"
import type { StructureRules } from "./structure.ts"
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
  /**
   * Whether the server refuses a value that is longer or has more digits than the type of its column
   * says, as `numeric(5,2)`. When false, an import does not refuse it either.
   */
  readonly enforcesSizes: boolean
}

/** How an engine tells the row level security of a table. */
export interface RowSecurityTexts {
  /** Whether the policies of a table are applied, and to whom, in a few words. */
  readonly state: (rowSecurity: RowSecurity) => string
  /** The conditions of a policy on one line, as SQL. Empty when it has none. */
  readonly conditions: (policy: Policy) => string
  /** The statement that creates a policy, with a part on each line. */
  readonly statement: (relation: RelationRef, policy: Policy) => string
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
  /** How its servers are described: in a profile, in its form and in a URL. */
  readonly profile: ProfileRules
  /** The types of a database: the built-in ones, and those of `Connection.types`. */
  readonly types: (definitions: readonly TypeDefinition[]) => TypeRegistry
  /** How its SQL is written. */
  readonly dialect: Dialect
  /** The name and the version of a server, such as `PostgreSQL 18.1`, as the server wrote it. */
  readonly describeServer: (server: ServerInfo) => string
  /** Null for an engine without policies: its `Relation.rowSecurity` is always empty. */
  readonly rowSecurity: RowSecurityTexts | null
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
  /**
   * Asks the server how it runs one statement. With `analyze` the statement runs to be measured, and
   * all it changed is undone, whether it worked, failed or was cancelled. A transaction that the user
   * opened stays open, with what was done before.
   *
   * Rejects with a `RefusedError` when `sql` cannot be explained, and with a `ServerError` when the
   * server refuses it: its position is the one in `sql`, whatever was sent around it.
   */
  readonly readPlan: (
    connection: Connection,
    sql: string,
    options: ReadPlanOptions,
  ) => Promise<ReadPlan>
  /** The queries that tell how much room things take, and who may do what. */
  readonly admin: AdminRules
  /** How its tables are changed from forms. Null for an engine that has no form for it yet. */
  readonly structure: StructureRules | null
}

/**
 * How to reach the servers of an engine. Only `src/services.ts` creates one: the interface and the
 * CLI call the services, which find the driver of each connection.
 */
export interface EngineDriver {
  /** That of its `Engine`. */
  readonly id: string
  readonly connections: ConnectionService
  readonly catalog: CatalogService
  readonly data: DataService
  /**
   * Looks for the password of a target where the programs of the engine do, once the keychain had
   * none. Null when there is none. It only ever receives the targets of its engine.
   */
  readonly findPassword: (target: ConnectionTarget) => Promise<FoundPassword | null>
  /** How its databases are backed up. Absent when PostuiSQL cannot do it yet. */
  readonly backups?: BackupService
}

/** What a driver receives from the program. */
export interface DriverOptions {
  /** Receives what the user should know and that is not an error, as a sentence. */
  readonly warn: (message: string) => void
}

/** Creates a driver. It opens no connection and reads nothing yet. */
export type DriverFactory = (options: DriverOptions) => EngineDriver

/** The engine of a target that names none. */
export const defaultEngineId = "postgresql"

/**
 * Finds an engine by its id, whatever the order of the list. Throws a `RefusedError` that names the
 * id when the list does not have it: another engine must never take its place.
 */
export function findEngine(engines: readonly Engine[], id: string): Engine {
  const engine = engines.find((one) => one.id === id)
  if (engine === undefined) {
    throw unknownEngine(
      id,
      engines.map((one) => one.id),
    )
  }
  return engine
}

/** Finds the driver of a target by the id of its engine, as `findEngine` does. */
export function findDriver(
  drivers: readonly EngineDriver[],
  { engine }: ConnectionTarget,
): EngineDriver {
  const id = engine ?? defaultEngineId
  const driver = drivers.find((one) => one.id === id)
  if (driver === undefined) {
    throw unknownEngine(
      id,
      drivers.map((one) => one.id),
    )
  }
  return driver
}

function unknownEngine(id: string, known: string[]): RefusedError {
  return new RefusedError(
    `PostuiSQL does not know the engine "${visible(id)}". Use one of these: ${known.sort().join(", ")}.`,
  )
}
