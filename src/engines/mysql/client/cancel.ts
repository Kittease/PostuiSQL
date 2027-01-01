// Stops what a session is running. These servers take the request as a statement, `KILL QUERY`, so it
// needs a second session, with a login of its own.
import { ConnectionError } from "../../../core/index.ts"
import type { CancelRequest } from "../../../core/requests.ts"
import { MysqlError } from "../errors.ts"
import type { Session } from "./session.ts"

/** How long the server has to take the request, the login included. */
const deliveryMs = 10_000

/** The session to stop is already over. */
const unknownSession = 1094

/** What tells a server from the others that can answer at the same address. */
function identitySql(isMariaDb: boolean): string {
  const uuid = isMariaDb ? "" : ", @@server_uuid"
  return `SELECT CONCAT_WS(' ', @@hostname, @@port, @@server_id${uuid})`
}

/** Reads what tells the server of a session from others. */
export async function readIdentity(session: Session): Promise<string> {
  const [result] = await session.query(identitySql(session.isMariaDb))
  return result?.rows[0]?.[0] ?? ""
}

/** The session whose statement is to stop. */
export interface StoppedSession {
  /** Its number on the server. */
  readonly connectionId: number
  /** What `readIdentity` gave for it. */
  readonly identity: string
  /** Settles when it is over, and has nothing left to stop. */
  readonly gone: Promise<void>
}

/**
 * Asks the server to stop what a session is running. It does nothing to a session that runs nothing.
 *
 * @param open opens the second session, with the same account.
 */
export function sendKill(
  stopped: StoppedSession,
  open: (signal: AbortSignal, timeoutMs: number) => Promise<Session>,
): CancelRequest {
  const abort = new AbortController()
  let isSent = false
  let isOver = false
  let settle = () => {}
  const settled = new Promise<void>((resolve) => {
    settle = resolve
  })

  const deliver = async () => {
    const helper = await open(abort.signal, deliveryMs)
    try {
      // The number of a session means another one on another server, as behind a load balancer.
      if ((await readIdentity(helper)) !== stopped.identity) {
        throw new ConnectionError(
          "unreachable",
          "Another server answered at the same address. Connect to one server rather than to a group of them.",
        )
      }
      if (isOver) {
        return
      }
      isSent = true
      await helper.query(`KILL QUERY ${stopped.connectionId}`)
    } catch (error) {
      if (!(error instanceof MysqlError && error.number === unknownSession)) {
        throw error
      }
    } finally {
      void helper.close()
    }
  }

  const delivered = new Promise<void>((resolve, reject) => {
    const end = () => {
      isOver = true
      clearTimeout(timer)
      abort.abort()
      settle()
    }
    const timer = setTimeout(() => {
      reject(undelivered(new ConnectionError("timeout", "The server did not answer in time.")))
      // Once sent, it can still arrive.
      if (!isSent) {
        end()
      }
    }, deliveryMs)
    deliver().then(
      () => {
        resolve()
        end()
      },
      (error: unknown) => {
        reject(undelivered(error))
        end()
      },
    )
    void stopped.gone.then(() => {
      resolve()
      end()
    })
  })
  return { delivered, settled }
}

function undelivered(error: unknown): ConnectionError {
  const problem = error instanceof ConnectionError ? error.problem : "unreachable"
  const reason = error instanceof Error ? error.message : String(error)
  return new ConnectionError(
    problem,
    `The statement could not be cancelled and may still be running. ${reason}`,
  )
}
