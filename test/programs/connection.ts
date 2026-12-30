// Connects to the server of TEST_DATABASE_URL and runs one query. The smoke test runs it with Node
// and as a native executable.
import type { ConnectionTarget } from "../../src/core/connection.ts"
import { connect } from "../../src/pg/connection.ts"
import { parseConnectionString, resolveParams } from "../../src/pg/params.ts"

const { options } = parseConnectionString(process.env.TEST_DATABASE_URL ?? "")
const params = resolveParams({ explicit: options })
const { host, port, database, user, sslMode, sslRootCert, readOnly } = params
const target: ConnectionTarget = { host, port, database, user, sslMode, sslRootCert, readOnly }
const connection = await connect(target, params.password?.reveal() ?? null)
console.log(`Connected to PostgreSQL ${connection.server.version}`)
for (const { command, rows } of await connection.query("SELECT 6 * 7")) {
  console.log(`${command}: ${rows[0]?.[0]}`)
}
await connection.close()
