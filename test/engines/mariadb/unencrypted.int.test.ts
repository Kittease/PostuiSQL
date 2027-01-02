// What the command line says when a server of MariaDB fails to encrypt.
// Not run natively: it runs the command line with Node. test/programs/mysql-client/unencrypted.ts is.
import { mariadbServer } from "../../../scripts/mysql.ts"
import { checkUnencrypted } from "../mysql/unencrypted-checks.ts"

checkUnencrypted(mariadbServer)
