// What the command line says when a server of MySQL fails to encrypt.
// Not run natively: it runs the command line with Node. test/programs/mysql-client/unencrypted.ts is.
import { mysqlServer } from "../../../scripts/mysql.ts"
import { checkUnencrypted } from "./unencrypted-checks.ts"

checkUnencrypted(mysqlServer)
