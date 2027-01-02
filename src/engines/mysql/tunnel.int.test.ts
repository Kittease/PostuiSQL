// Sessions of MySQL through an SSH server. `test/engines/mysql/native.int.test.ts` runs this file again
// as a native executable.
import { mysqlServer } from "../../../scripts/mysql.ts"
import { createDatabaseOn } from "../../../test/helpers/db.ts"
import { checkSshSessions } from "../../../test/helpers/ssh-checks.ts"
import { createMysqlDriver } from "./mysql.driver.ts"

const database = createDatabaseOn(mysqlServer)

await checkSshSessions({
  driver: createMysqlDriver(),
  // Its name and its port in `docker-compose.yml`.
  target: {
    host: "mysql",
    port: 3306,
    database: database.name,
    user: "postuisql",
    sslMode: "prefer",
    sslRootCert: null,
    readOnly: false,
    engine: "mysql",
  },
  password: "postuisql",
  nameSql: "SELECT DATABASE()",
  slowSql: "SELECT SLEEP(600)",
})
