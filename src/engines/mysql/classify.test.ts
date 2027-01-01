// What a statement of MySQL or MariaDB does. One reading serves both, so each case is given to both.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import type { Dialect } from "../../core/index.ts"
import { splitStatements } from "../../sql/statements.ts"
import { mariadbDialect } from "../mariadb/dialect.ts"
import { mysqlDialect } from "./dialect.ts"

const both: readonly [name: string, dialect: Dialect][] = [
  ["MySQL", mysqlDialect],
  ["MariaDB", mariadbDialect],
]

/** What each statement does, such as `update writes update-without-where`. */
function read(sql: string, dialect: Dialect): string[] {
  return splitStatements(sql, dialect).map(({ kind, wrappable, writes, risks }) =>
    [kind, ...(wrappable ? ["wrappable"] : []), ...(writes ? ["writes"] : []), ...risks].join(" "),
  )
}

const statements: readonly [sql: string, found: string][] = [
  ["select 1", "select wrappable"],
  ["(select 1) union (select 2)", "select wrappable"],
  ["values row(1, 2)", "select wrappable"],
  ["table a", "select wrappable"],
  ["with a as (select 1) select * from a", "select wrappable"],
  ["select straight_join a from b", "select wrappable"],
  // What another query cannot hold.
  ["select sql_calc_found_rows a from b", "select"],
  ["select sql_no_cache a from b", "select"],
  ["select a into @b from c", "select"],
  ["select * from a procedure analyse()", "select"],
  ["select a into outfile '/tmp/a' from b", "select writes"],
  ["table a into dumpfile '/tmp/a'", "select writes"],
  ["select * from a for update", "select writes"],
  ["select * from a for share skip locked", "select writes"],
  ["select * from a lock in share mode", "select writes"],
  ["insert into a values (1)", "insert writes"],
  ["insert ignore into a select * from b", "insert writes"],
  // It deletes the rows with the same key.
  ["replace into a values (1)", "insert writes replace"],
  ["replace low_priority a set b = 1", "insert writes replace"],
  ["update a set b = 1", "update writes update-without-where"],
  ["update a set b = 1 where c = 2", "update writes"],
  ["update a set b = (select 1 from c where d = 1)", "update writes update-without-where"],
  ["update a set b = case when 1 then 2 else 3 end where c = 1", "update writes"],
  ["delete from a", "delete writes delete-without-where"],
  ["delete a from a join b on a.c = b.c", "delete writes delete-without-where"],
  ["delete from a where b = 1 limit 1", "delete writes"],
  ["with a as (select 1) delete from b", "delete writes delete-without-where"],
  ["with a(b, c) as (select 1, 2) update d set e = 1 where f", "update writes"],
  ["drop table a", "ddl writes drop"],
  ["drop database a", "ddl writes drop"],
  ["drop prepare a", "other"],
  ["truncate a", "ddl writes truncate"],
  ["create table a (b int)", "ddl writes"],
  ["create or replace table a (b int)", "ddl writes drop"],
  ["create or replace temporary table a (b int)", "ddl writes drop"],
  ["create or replace view a as select 1", "ddl writes"],
  ["alter table a drop b", "ddl writes drop"],
  ["alter table a drop column b", "ddl writes drop"],
  ["alter online table a drop b", "ddl writes drop"],
  ["alter table a drop index b, drop primary key, drop foreign key c", "ddl writes"],
  ["alter table a alter b drop default", "ddl writes"],
  ["alter table a drop partition b", "ddl writes drop"],
  ["alter table a truncate partition b", "ddl writes truncate"],
  ["alter table a discard tablespace", "ddl writes drop"],
  ["alter table a add discard int, add truncate int", "ddl writes"],
  ["rename table a to b", "ddl writes"],
  ["grant select on a.* to 'b'@'%'", "ddl writes"],
  ["start transaction read only", "transaction"],
  ["begin", "transaction"],
  ["commit work", "transaction"],
  ["savepoint a", "transaction"],
  ["xa start 'a'", "transaction"],
  ["set @global = 1", "set"],
  ["set session a = 1", "set"],
  ["set global a = 1", "set writes"],
  ["set a = 1, global b = 2", "set writes"],
  ["set @@global.a = 1", "set writes"],
  ["set persist a = 1", "set writes"],
  ["set password = 'a'", "ddl writes"],
  ["explain delete from a", "other"],
  ["describe a", "other"],
  ["explain analyze select 1", "other"],
  ["explain analyze format = tree delete from a", "other writes delete-without-where"],
  ["analyze table a", "other"],
  ["analyze no_write_to_binlog table a", "other"],
  ["lock tables a write", "other writes"],
  ["load data infile 'a' into table b", "other writes"],
  ["load data infile 'a' replace into table b", "other writes replace"],
  ["optimize table a", "other writes"],
  ["stop replica", "other writes"],
  ["show tables", "other"],
  ["call a()", "other"],
  // Only MariaDB knows these: for MySQL they are errors, so nothing is lost by reading them.
  ["analyze update a set b = 1", "other writes update-without-where"],
  ["analyze format = json delete from a", "other writes delete-without-where"],
  ["set statement max_statement_time = 1 for delete from a", "delete writes delete-without-where"],
  ["set statement max_statement_time = 1 for select 1", "select"],
]

const blocks: readonly [sql: string, found: string][] = [
  ["begin not atomic delete from a; end", "other writes delete-without-where"],
  [
    "begin not atomic update a set b = case when 1 then 2 else 3 end where c = 1; end",
    "other writes",
  ],
  ["begin not atomic if a then truncate b; else drop table c; end if; end", "truncate drop"],
  ["begin not atomic while a do delete from b; end while; end", "delete-without-where"],
  ["begin not atomic a:loop delete from b; end loop; end", "delete-without-where"],
  ["begin not atomic case a when 1 then drop table b; end case; end", "drop"],
  [
    "begin not atomic declare exit handler for sqlexception truncate a; select 1; end",
    "other writes truncate",
  ],
]

for (const [name, dialect] of both) {
  describe(`${name} tells`, () => {
    for (const [sql, found] of statements) {
      test(sql, () => assert.deepEqual(read(sql, dialect), [found]))
    }

    test("what the statements of a block do", () => {
      for (const [sql, found] of blocks) {
        const [only = "", ...others] = read(sql, dialect)
        assert.deepEqual(others, [], sql)
        assert.ok(only.startsWith("other writes") && only.endsWith(found), `${sql}: ${only}`)
      }
    })

    test("what is in a comment that the server runs", () => {
      const cases: [sql: string, found: string][] = [
        ["/*! drop table a */", "ddl writes drop"],
        ["/*!50001 drop table a */", "ddl writes drop"],
        ["select 1 /*!50001 into outfile 'a' */", "select writes"],
        ["/* drop table a */ select 1", "select wrappable"],
      ]
      for (const [sql, found] of cases) assert.deepEqual(read(sql, dialect), [found], sql)
    })

    test("what a server that is too old for a comment does", () => {
      const cases: [sql: string, found: string][] = [
        ["delete from a /*!99999 where b = 1 */", "delete writes delete-without-where"],
        ["delete from a /*!50701 where b = 1 */", "delete writes delete-without-where"],
        ["delete from a /*! where b = 1 */", "delete writes"],
        ["/*!80000 explain */ delete from a", "other writes delete-without-where"],
      ]
      for (const [sql, found] of cases) assert.deepEqual(read(sql, dialect), [found], sql)
    })

    test("a word in a string, a name or a comment from syntax", () => {
      const cases: [sql: string, found: string][] = [
        ["update a set b = 'where'", "update writes update-without-where"],
        ['update a set b = "where"', "update writes update-without-where"],
        ["update a set b = 1 # where c = 1", "update writes update-without-where"],
        ["update a set b = 1 -- where c = 1", "update writes update-without-where"],
        ["delete from `where`", "delete writes delete-without-where"],
        ["delete from a.where", "delete writes delete-without-where"],
      ]
      for (const [sql, found] of cases) assert.deepEqual(read(sql, dialect), [found], sql)
    })

    test("where a statement ends, whatever a body holds", () => {
      const bodies = [
        "create procedure a() begin select 1; select 2; end",
        "create or replace definer = `a`@`b` procedure c() begin select 1; end",
        "create procedure a() b:begin if c then set d = 1; end if; end",
        "create procedure a() begin while b do set c = 1; end while; repeat set c = 1; until c end repeat; end",
        "create procedure a() begin case b when 1 then select 1; end case; select case when 1 then 2 end; end",
        "create trigger a before insert on b for each row begin set new.c = 1; end",
        "/*!50003 create*/ /*!50017 definer=`a`@`b`*/ /*!50003 trigger c before insert on d for each row begin set @e = 1; end */",
        "create event a on schedule every 1 day do begin delete from b; end",
        "begin not atomic select 1; end",
      ]
      for (const body of bodies) {
        const found = splitStatements(`${body}; select 3`, dialect).map(({ text }) => text)
        assert.deepEqual(found, [body, "select 3"])
      }
    })

    test("BEGIN from the start of a body", () => {
      const found = splitStatements("begin; delete from a; commit", dialect)
      assert.deepEqual(
        found.map(({ text }) => text),
        ["begin", "delete from a", "commit"],
      )
      const table = splitStatements("create table event (begin int, c int); select 1", dialect)
      assert.equal(table.length, 2)
    })

    test("where a statement ends after DELIMITER", () => {
      const sql = `delimiter $$
create trigger a before insert on b for each row if new.c then set new.c = 1; end if$$
DELIMITER ;
select 1; select 2`
      assert.deepEqual(
        splitStatements(sql, dialect).map(({ text }) => text),
        [
          "create trigger a before insert on b for each row if new.c then set new.c = 1; end if",
          "select 1",
          "select 2",
        ],
      )
    })
  })
}

test("only MariaDB runs what is in /*M! */", () => {
  assert.deepEqual(read("/*M! drop table a */", mariadbDialect), ["ddl writes drop"])
  assert.deepEqual(read("/*M!100100 drop table a */", mariadbDialect), ["ddl writes drop"])
  assert.deepEqual(read("/*M! drop table a */", mysqlDialect), [])
  const filtered = "delete from a /*M! where b = 1 */"
  assert.deepEqual(read(filtered, mariadbDialect), ["delete writes"])
  assert.deepEqual(read(filtered, mysqlDialect), ["delete writes delete-without-where"])
})
