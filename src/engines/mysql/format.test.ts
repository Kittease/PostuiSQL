// How the formatter lays out the SQL of MySQL. What MariaDB writes the same is given to both.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { formatSql } from "../../sql/format.ts"
import { mariadbDialect } from "../mariadb/dialect.ts"
import { mysqlDialect } from "./dialect.ts"

interface Fixture {
  name: string
  before: string
  after: string
}

const shared: Fixture[] = [
  {
    name: "a query with backquotes, WITH ROLLUP and a limit of two numbers",
    before:
      "select `id`,status from `shop`.orders o where total>100 and a<=>null group by 1 with rollup having count(*)>1 order by id desc limit 10,5;",
    after: `SELECT \`id\`, status
FROM \`shop\`.orders o
WHERE total > 100
  AND a <=> NULL
GROUP BY 1 WITH ROLLUP
HAVING count(*) > 1
ORDER BY id DESC
LIMIT 10, 5;`,
  },
  {
    name: "ON DUPLICATE KEY UPDATE",
    before:
      "insert ignore into orders (id,total) values (1,2),(3,4) on duplicate key update total=values(total), n=n+1",
    after: `INSERT IGNORE INTO orders (id, total)
VALUES (1, 2), (3, 4)
ON DUPLICATE KEY UPDATE total = values(total), n = n + 1`,
  },
  {
    name: "REPLACE INTO, as an INSERT",
    before: "replace into orders (id,total) values (1,2)",
    after: "REPLACE INTO orders (id, total)\nVALUES (1, 2)",
  },
  {
    name: "INSERT ... SET",
    before: "insert into a set b=1,c=2",
    after: "INSERT INTO a\nSET b = 1, c = 2",
  },
  {
    name: "an UPDATE of two tables",
    before:
      "update orders o join customers c on c.id=o.customer_id set o.total=0 where c.vip=1 limit 3",
    after: `UPDATE orders o
JOIN customers c ON c.id = o.customer_id
SET o.total = 0
WHERE c.vip = 1
LIMIT 3`,
  },
  {
    name: "functions that are also keywords",
    before:
      "select if(a,1,2), left(b,2), mod(a,2), a mod 2, replace(b,'c','d'), database() from e where match (b) against ('c' in boolean mode)",
    after: `SELECT
  IF(a, 1, 2),
  LEFT(b, 2),
  MOD(a, 2),
  a MOD 2,
  REPLACE(b, 'c', 'd'),
  DATABASE()
FROM e
WHERE MATCH(b) AGAINST ('c' IN BOOLEAN MODE)`,
  },
  {
    name: "variables and operators",
    before: "select @a:=@a+1,@@global.max_connections,a->'$.b',!c,-1,a!=-1,~d from e",
    after: "SELECT @a := @a + 1, @@global.max_connections, a -> '$.b', !c, -1, a != -1, ~d\nFROM e",
  },
  {
    name: "comments of every form",
    before: "select /*!50001 sql_no_cache */ a from b -- c\nwhere d=1 # e",
    after: "SELECT /*!50001 SQL_NO_CACHE */ a\nFROM b -- c\nWHERE d = 1 # e",
  },
  {
    name: "the name of a table, whose case counts",
    before: "select * from transaction t join event e on e.id=t.id",
    after: "SELECT *\nFROM transaction t\nJOIN event e ON e.id = t.id",
  },
  {
    name: "STRAIGHT_JOIN, before the columns and between two tables",
    before: "select straight_join a from b straight_join c on b.d=c.d where e=1",
    after: "SELECT STRAIGHT_JOIN a\nFROM b\nSTRAIGHT_JOIN c ON b.d = c.d\nWHERE e = 1",
  },
  {
    name: "a locking read",
    before: "select a from b for update skip locked",
    after: "SELECT a\nFROM b\nFOR UPDATE SKIP LOCKED",
  },
  {
    name: "the account of a user",
    before: "grant select on shop.* to 'ada'@'%'",
    after: "GRANT SELECT ON shop.* TO 'ada'@'%'",
  },
  {
    name: "a body, which stays as it is, and what comes after it",
    before: "create procedure a() begin select 1;  select 2; end; select 3,4",
    after: "create procedure a() begin select 1;  select 2; end;\nSELECT 3, 4",
  },
  {
    name: "the statements around DELIMITER",
    before:
      "delimiter $$\ncreate procedure a() begin select 1; end$$\ndelimiter ;\nselect 1,2; select 3,4;",
    after:
      "delimiter $$\ncreate procedure a() begin select 1; end$$\ndelimiter ;\nSELECT 1, 2;\nSELECT 3, 4;",
  },
]

const mysqlOnly: Fixture[] = [
  {
    name: "the rows of VALUES",
    before: "select * from (values row(1,2), row(3,4)) as a",
    after: "SELECT *\nFROM (VALUES ROW(1, 2), ROW(3, 4)) AS a",
  },
  {
    name: "LATERAL and ->>",
    before: "select a->>'$.b' from c, lateral (select 1) as d",
    after: "SELECT a ->> '$.b'\nFROM c, LATERAL (SELECT 1) AS d",
  },
]

for (const [name, dialect, fixtures] of [
  ["MySQL", mysqlDialect, [...shared, ...mysqlOnly]],
  ["MariaDB", mariadbDialect, shared],
] as const) {
  describe(`the formatter of ${name} writes`, () => {
    for (const { name: what, before, after } of fixtures) {
      test(what, () => {
        assert.equal(formatSql(before, dialect), after)
        assert.equal(formatSql(after, dialect), after, "a second time")
      })
    }
  })
}
