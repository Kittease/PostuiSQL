// Many rows on the development server of MariaDB.
import { mariadbServer } from "../../../scripts/mysql.ts"
import { checkRows } from "../mysql/row-checks.ts"

checkRows(mariadbServer)
