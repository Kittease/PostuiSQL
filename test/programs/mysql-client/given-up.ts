// Gives up connections to an encrypted server of MySQL as their handshake ends.
import type { ConnectionTarget } from "../../../src/core/index.ts"
import { openSession } from "../../../src/engines/mysql/client/session.ts"
import { openSocket, SocketList } from "../../../src/engines/mysql/client/socket.ts"
import { startFakeMysql } from "../../helpers/fake-mysql.ts"
import { allGivenUp, giveUp } from "../../helpers/handshakes.ts"

export const expected = allGivenUp

/** Prints how many connections were given up. */
export async function run(): Promise<void> {
  // It reads the login and never answers.
  const server = await startFakeMysql({ tls: "server", answers: [] })
  const targetOf = (user: string): ConnectionTarget => ({
    host: "localhost",
    port: server.port,
    database: "shop",
    user,
    sslMode: "require",
    sslRootCert: null,
    readOnly: false,
  })
  await giveUp({
    openSocket: async () => {
      const sockets = new SocketList()
      await openSocket(
        targetOf("ada"),
        "require",
        (socket) => sockets.add(socket),
        () => {},
      )
      return () => sockets.destroy()
    },
    refuse: () => openSession(targetOf("a\0da"), null, { allowCleartextPassword: false }),
    connect: (signal) =>
      openSession(targetOf("ada"), null, { allowCleartextPassword: false, signal, timeoutMs: 0 }),
  })
  server.stop()
}
