// The `CREATE TABLE` of MariaDB, read and changed.
import { mariadbServer } from "../../../scripts/mysql.ts"
import { mariadbDialect } from "../../../src/engines/mariadb/dialect.ts"
import { checkTableStatements } from "../mysql/table-statement-checks.ts"

checkTableStatements({ server: mariadbServer, dialect: mariadbDialect, tables: 11 })
