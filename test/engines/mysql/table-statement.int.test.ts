// The `CREATE TABLE` of MySQL, read and changed.
import { mysqlServer } from "../../../scripts/mysql.ts"
import { mysqlDialect } from "../../../src/engines/mysql/dialect.ts"
import { checkTableStatements } from "./table-statement-checks.ts"

checkTableStatements({ server: mysqlServer, dialect: mysqlDialect, tables: 10 })
