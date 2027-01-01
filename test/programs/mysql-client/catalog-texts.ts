// Prints what the catalog of MySQL and MariaDB makes of the texts of `information_schema`, without a
// server.
import { mariadbDialect } from "../../../src/engines/mariadb/dialect.ts"
import {
  type CatalogSource,
  checkOf,
  declarationOf,
  defaultOf,
  jsonColumnOf,
  typeNameOf,
} from "../../../src/engines/mysql/catalog-texts.ts"
import { mysqlDialect } from "../../../src/engines/mysql/dialect.ts"
import { typeNumberOf } from "../../../src/engines/mysql/type-numbers.ts"

export const expected = [
  "types: bigint unsigned, int(5) unsigned zerofill, boolean, year, enum('int(11)')",
  "declared: enum, set('a')",
  "json: a`b, none",
  "mysql: 'it''s \\\\', 'a\\nb', x'6162', 1.50, CURRENT_TIMESTAMP(3), none",
  "mariadb: 'it''s', CURRENT_TIMESTAMP, none",
  "expression: concat('a\\'b','é€日🐬')",
  "checks: CHECK (`a` <> ')'), CHECK ((`a` > 0) or (`b` > 0))",
]

export function run(): void {
  const mysql: CatalogSource = { dialect: mysqlDialect, isMariaDb: false }
  const mariadb: CatalogSource = { dialect: mariadbDialect, isMariaDb: true }
  const text = typeNumberOf("varchar(40)") ?? 0
  const moment = typeNumberOf("timestamp(3)") ?? 0
  const types = [
    "bigint(20) unsigned",
    "int(5) unsigned zerofill",
    "tinyint(1)",
    "year(4)",
    "enum('int(11)')",
  ]
  console.log(`types: ${types.map(typeNameOf).join(", ")}`)
  console.log(`declared: ${["enum('a','?')", "set('a')"].map(declarationOf).join(", ")}`)
  const checks = ["json_valid(`a``b`)", "`a` > 0"]
  console.log(`json: ${checks.map((check) => jsonColumnOf(check) ?? "none").join(", ")}`)
  const ofMysql = [
    defaultOf("it's \\", "", text, mysql),
    defaultOf("a\nb", "", text, mysql),
    defaultOf("0x6162", "", typeNumberOf("varbinary(4)") ?? 0, mysql),
    defaultOf("1.50", "", typeNumberOf("decimal(5,2)") ?? 0, mysql),
    defaultOf("CURRENT_TIMESTAMP(3)", "DEFAULT_GENERATED", moment, mysql),
    defaultOf(null, "", text, mysql),
  ]
  console.log(`mysql: ${ofMysql.map((value) => value ?? "none").join(", ")}`)
  const ofMariaDb = [
    defaultOf("'it''s'", "", text, mariadb),
    defaultOf("current_timestamp()", "", moment, mariadb),
    defaultOf("NULL", "", text, mariadb),
  ]
  console.log(`mariadb: ${ofMariaDb.map((value) => value ?? "none").join(", ")}`)
  const expression = Buffer.from(
    "concat(_utf8mb4\\'a\\\\\\'b\\',_utf8mb4\\'é€日🐬\\')",
    "utf8",
  ).toString("latin1")
  console.log(`expression: ${defaultOf(expression, "DEFAULT_GENERATED", text, mysql) ?? "none"}`)
  const conditions = [
    checkOf("(`a` <> _utf8mb4\\')\\')", mysql),
    checkOf("(`a` > 0) or (`b` > 0)", mariadb),
  ]
  console.log(`checks: ${conditions.join(", ")}`)
}
