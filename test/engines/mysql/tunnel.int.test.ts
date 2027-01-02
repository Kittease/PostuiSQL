// What the command line does with a server of MySQL behind an SSH server.
// Not run natively: it runs the command line with Node. src/engines/mysql/tunnel.int.test.ts is, and
// test/ssh.int.test.ts runs the app itself.
import { mysqlServer } from "../../../scripts/mysql.ts"
import { createDatabaseOn } from "../../helpers/db.ts"
import { checkSshCommands } from "../../helpers/ssh-cli-checks.ts"

const { name } = createDatabaseOn(mysqlServer)

await checkSshCommands(
  {
    engine: "mysql",
    host: "mysql",
    port: 3306,
    database: name,
    user: "postuisql",
    env: { MYSQL_PWD: "postuisql" },
  },
  [["Node", async () => undefined]],
)
