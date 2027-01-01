// Which statements of MySQL and MariaDB hold a password, and so are not written in the history.
import assert from "node:assert/strict"
import { test } from "node:test"
import { hasPassword } from "../../ui/history/entries.ts"
import { mariadbDialect } from "../mariadb/dialect.ts"
import { mysqlDialect } from "./dialect.ts"

const secret: readonly string[] = [
  "create user ada identified by 'x'",
  "create user 'ada'@'%' identified by 'x'",
  'create user ada identified by "x"',
  "create user ada identified with caching_sha2_password by 'x'",
  "create user ada identified with 'caching_sha2_password' by 'x'",
  "create user ada identified with mysql_native_password as 'x'",
  "create user ada identified via mysql_native_password using 'x'",
  "create user ada identified via ed25519 using password('x')",
  "create user ada identified by password 'x'",
  "alter user ada identified by 'x' replace 'y'",
  "alter user user() identified by 'x'",
  "set password = 'x'",
  "set password = password('x')",
  "set password for ada = 'x'",
  "set password for 'ada' = 'x'",
  "set password for 'ada'@'%' = 'x'",
  "set password for ada@localhost = 'x'",
  "set password for `ada`@`localhost` = 'x'",
  "set password for current_user() = 'x'",
  "change replication source to source_password = 'x'",
  "change master to master_password='x'",
  "start replica user = 'ada' password = 'x'",
  "create server a foreign data wrapper mysql options (user 'ada', password 'x')",
  "update users set password = 'x'",
  "update users set `password` = 'x'",
  "/*!50001 create user ada identified by 'x' */",
  "select 'mysql://ada:x@localhost/shop'",
]

const plain: readonly string[] = [
  "select 'x'",
  "select * from a where b = 'x'",
  "select * from a where @b = 'x'",
  "set @a = 'x'",
  "set @a = 'x', @b = 'y'",
  "select 'a', @b, 'c'",
  "select a from b group by 'x' order by 'y'",
  "select a as 'x' from b",
  "load data infile 'a' into table b fields terminated by ',' enclosed by '\"' lines starting by 'x'",
  "select group_concat(a separator ',') from b",
  "create user ada",
  "grant select on a.* to 'ada'@'%'",
  "select convert(a using utf8mb4), 'x' from b",
]

for (const [name, dialect] of [
  ["MySQL", mysqlDialect],
  ["MariaDB", mariadbDialect],
] as const) {
  test(`${name} finds the statements with a password`, () => {
    assert.deepEqual(
      secret.filter((sql) => !hasPassword(sql, dialect)),
      [],
    )
  })

  test(`${name} leaves the other statements`, () => {
    assert.deepEqual(
      plain.filter((sql) => hasPassword(sql, dialect)),
      [],
    )
  })
}
