// Many rows on the development server of MySQL.
import { mysqlServer } from "../../../scripts/mysql.ts"
import { checkRows } from "./row-checks.ts"

checkRows(mysqlServer)
