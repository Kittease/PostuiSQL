// The sessions that a fake server answers, for the tests and the native comparison of the view.
import {
  createShopDatabase,
  FakeConnection,
  type FakeDatabase,
  sampleProfiles,
} from "../../core/fakes/index.ts"
import { targetOf, type Value } from "../../core/index.ts"
import { defaultEngine } from "../../engines/index.ts"

/** What a row of the server has. What is left out is that of a program that runs a statement. */
export interface FakeSession {
  readonly id: number
  readonly startedAt?: string | null
  readonly kind?: string | null
  readonly user?: string | null
  readonly database?: string | null
  readonly application?: string
  readonly client?: string | null
  readonly state?: string | null
  readonly seconds?: number | null
  readonly transaction?: number | null
  readonly lockers?: string | null
  readonly sql?: string | null
}

/** The sessions of the drawings in `docs/spec.md`. The fake clock starts on that day at 12:00. */
export const sampleSessions: readonly FakeSession[] = [
  {
    id: 8165,
    seconds: 12,
    transaction: 12,
    lockers: "8151",
    sql: "UPDATE orders\nSET status = 'paid'\nWHERE id = 1042",
  },
  {
    id: 8170,
    seconds: 9,
    transaction: 9,
    lockers: "8165",
    sql: "UPDATE orders SET status = 'void' WHERE id = 1042",
  },
  {
    id: 8203,
    user: "etl",
    application: "nightly-export",
    seconds: 380,
    transaction: 380,
    sql: "SELECT * FROM audit.events ORDER BY happened_at",
  },
  {
    id: 8151,
    user: "ada",
    application: "psql",
    client: "10.0.4.31",
    state: "idle in transaction",
    seconds: 840,
    transaction: 845,
    sql: "UPDATE orders SET total = total WHERE id = 1042",
  },
  // The number of the first session of the fake: the one that the user works in.
  {
    id: 1,
    user: "ada",
    application: "PostuiSQL",
    client: null,
    state: "idle",
    seconds: 3,
    transaction: null,
    sql: "SELECT * FROM public.orders",
  },
  { id: 8122, state: "idle", seconds: 40, transaction: null, sql: "COMMIT" },
  {
    id: 8077,
    startedAt: null,
    kind: null,
    user: "admin",
    database: "postgres",
    application: "",
    client: null,
    state: null,
    seconds: null,
    transaction: null,
    sql: "<insufficient privilege>",
  },
  {
    id: 71,
    kind: "checkpointer",
    user: null,
    database: null,
    application: "",
    client: null,
    state: null,
    seconds: null,
    transaction: null,
    sql: "",
  },
]

function rowOf(session: FakeSession): Value[] {
  const { id, startedAt = "2026-12-30 09:00:00.000000+00", kind = "client backend" } = session
  const { user = "app_rw", database = "shop", application = "checkout-api" } = session
  const { client = "10.0.4.17", state = "active", seconds = 1, transaction = 1 } = session
  const { lockers = null, sql = "SELECT 1" } = session
  const inState = seconds === null ? null : String(seconds)
  const open = transaction === null ? null : String(transaction)
  return [
    ...[String(id), startedAt, kind, user, database, application, client, state],
    ...[inState, open, lockers, sql, "2026-12-30 11:59:48.000000+00"],
  ]
}

/** Makes a fake server answer these sessions, whatever it answered before. */
export async function answerSessions(
  database: FakeDatabase,
  sessions: readonly FakeSession[],
): Promise<void> {
  const [profile] = sampleProfiles
  if (profile === undefined) {
    return
  }
  // The fake does not know the statement of the engine. This tells its text, on another database: the
  // numbers of the sessions of this one stay as they are.
  const connection = new FakeConnection(createShopDatabase(), targetOf(profile))
  await defaultEngine()
    .admin.sessions?.list(connection, {})
    .catch(() => {})
  database.respond(connection.statements[0] ?? "", { rows: sessions.map(rowOf) })
}
