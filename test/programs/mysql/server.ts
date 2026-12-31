// How the programs of this spike reach the server that `run.ts` started for them.
import { type Client, connect, type Options } from "./client.ts"
import { ServerError } from "./packets.ts"

export const isMariaDb = process.env.SPIKE_ENGINE === "mariadb"
export const rootPassword = "root secret"
/** Longer than the nonce, and not only ASCII. */
export const userPassword = "pässword of the spike, 日本 🐬"

/** What to change of the usual options: the account `root`, encrypted, without a database. */
export interface Changes {
  readonly user?: string
  readonly password?: string
  readonly database?: string
  readonly tls?: Options["tls"]
  readonly authority?: string
  readonly multiStatements?: boolean
}

export function open(changes: Changes = {}): Promise<Client> {
  return connect({
    host: "localhost",
    port: Number(process.env.SPIKE_PORT),
    user: changes.user ?? "root",
    password: changes.password ?? rootPassword,
    database: changes.database ?? "",
    tls: changes.tls ?? "any",
    authority: changes.authority ?? process.env.SPIKE_CA ?? "",
    multiStatements: changes.multiStatements ?? false,
  })
}

/** The first value of the first row, or `NULL`. */
export async function firstValue(client: Client, sql: string): Promise<string> {
  const [result] = await client.query(sql)
  return result?.rows[0]?.[0] ?? "NULL"
}

export function describe(error: unknown): string {
  if (error instanceof ServerError) {
    return `error ${error.code} (${error.state}) ${error.message}`
  }
  return error instanceof Error ? `${error.name}: ${error.message}` : "unknown"
}

/** Prints what `run` gives, or its error. */
export async function report(title: string, run: () => Promise<string>): Promise<void> {
  let answer: string
  try {
    answer = await run()
  } catch (error) {
    answer = describe(error)
  }
  console.log(`${title}: ${answer}`)
}

export async function runAll(client: Client, statements: readonly string[]): Promise<void> {
  for (const statement of statements) {
    try {
      await client.query(statement)
    } catch (error) {
      throw new Error(`${statement.slice(0, 80)}: ${describe(error)}`)
    }
  }
}
