// Sessions of PostgreSQL through an SSH server. `test/connection-native.int.test.ts` runs this file
// again as a native executable.
import { connectionsTo } from "../../../test/helpers/connection.ts"
import { createTestDatabase } from "../../../test/helpers/db.ts"
import { checkSshSessions } from "../../../test/helpers/ssh-checks.ts"
import { createPostgresqlDriver } from "./postgresql.driver.ts"

const { targetWith } = connectionsTo(createTestDatabase())
// Its name and its port in `docker-compose.yml`.
const target = targetWith({ host: "postgres", port: 5432 })

await checkSshSessions({
  driver: createPostgresqlDriver({ warn: () => {} }),
  target,
  password: target.user,
  nameSql: "SELECT current_database()",
  slowSql: "SELECT pg_sleep(600)",
})
