// The SQL of MySQL and MariaDB: their tokens, statements, values, layout, filters and completion.
import { createShopDatabase } from "../../../src/core/fakes/index.ts"
import type { Dialect } from "../../../src/core/index.ts"
import { mariadbDialect } from "../../../src/engines/mariadb/dialect.ts"
import { mysqlDialect } from "../../../src/engines/mysql/dialect.ts"
import { bytesType } from "../../../src/engines/mysql/type-numbers.ts"
import { complete } from "../../../src/sql/complete.ts"
import { EditedTokens } from "../../../src/sql/edited-tokens.ts"
import { formatSql } from "../../../src/sql/format.ts"
import { addCondition, addSort } from "../../../src/sql/rewrite.ts"
import { splitStatements } from "../../../src/sql/statements.ts"
import { type Token, tokenize } from "../../../src/sql/tokenizer.ts"
import { hasPassword } from "../../../src/ui/history/entries.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "punctuation /*!50001",
  "delimiter $$",
  "ON DUPLICATE KEY UPDATE total = values(total)",
  "delete writes delete-without-where",
  "other writes drop",
  "where (a || b)",
  "`order_items`, `orders`",
  "X'4142'",
  "0 mistakes",
]

const texts: readonly string[] = [
  "select `a``b`, \"c\", 'd\\'e' from `t` # f\nwhere a<=>null -- g\nand @@global.h != -1 || i->>'$.j';",
  "/*!50001 drop table a */; /*M! drop table b */; delete from c /*!99999 where d = 1 */",
  "delimiter $$\ncreate trigger a before insert on b for each row begin set new.c=1; end$$\ndelimiter ;\nselect 1,2;",
  "insert ignore into o (id,total) values (1,2) on duplicate key update total=values(total)",
  "begin not atomic if a then drop table b; end if; end; select 'é漢🐘' as `é漢🐘`",
  "create procedure a() b:begin while c do set d=1; end while; end; update a set b=1",
  "set statement max_statement_time=1 for delete from a; analyze update a set b=1; explain delete from a",
  "select if(a,1,2), left(b,2) from c straight_join d on c.e=d.e where match (f) against ('g')",
]

function describeTokens(tokens: readonly Token[]): string {
  return tokens.map(({ kind, text, closed }) => `${kind} ${text}${closed ? "" : " …"}`).join("\n")
}

function show(name: string, dialect: Dialect): void {
  console.log(`== ${name}`)
  let mistakes = 0
  for (const sql of texts) {
    console.log(describeTokens(tokenize(sql, dialect)))
    for (const { kind, wrappable, writes, risks, text } of splitStatements(sql, dialect)) {
      const notes = [kind, ...(wrappable ? ["wrappable"] : []), ...(writes ? ["writes"] : [])]
      console.log([...notes, ...risks].join(" "), JSON.stringify(text))
    }
    console.log(formatSql(sql, dialect))
    // The text typed one character at a time, as the editor reads it.
    const edited = new EditedTokens(dialect)
    for (let length = 0; length <= sql.length; length++) {
      const typed = sql.slice(0, length)
      const found = describeTokens(edited.read(typed.split("\n")))
      if (found !== describeTokens(tokenize(typed, dialect))) mistakes++
    }
  }
  console.log(`${mistakes} mistakes`)

  const query = "select * from t where a || b"
  const filtered = addCondition(
    query,
    { kind: "column", column: "My n", operator: "=", values: ["a'\\"] },
    dialect,
  )
  console.log(addSort(filtered, { kind: "column", column: "order", descending: true }, dialect))

  const types = [0, 1, 3, 5, 16, 245, 246, 253, 0x101, bytesType(252)]
  for (const value of [null, "1", "-0", "1.5", "t", "\\x4142", "a'\\\0"]) {
    const written = types.map((type) =>
      [
        dialect.literal(value, type, "condition"),
        dialect.literal(value, type, "change"),
        dialect.literal(value, type, "export"),
      ].join(" "),
    )
    console.log(written.join(" | "))
  }
  const names = ["orders", "Order", "1a", "a`b", "begin", "lateral", "current_role", "é"]
  console.log(names.map((word) => dialect.quoteIdentifier(word)).join(", "))
  console.log(dialect.asText("a", null), dialect.asText("a", 9), dialect.matches("a", "?"))

  const catalog = createShopDatabase().snapshot()
  for (const sql of [
    "",
    "select * from `or",
    "insert into orders (id) values (1) on duplicate key update ",
    "delimiter $$\nselect 1$$\nselect * from orders where ",
    "create ",
    "select json_",
    "select 1 # ",
  ]) {
    const { suggestions } = complete(sql, sql.length, catalog, dialect)
    console.log(JSON.stringify(sql), suggestions.map(({ text }) => text).join(", "))
  }
  const secrets = [
    "create user a identified by 'b'",
    "set password for 'a'@'%' = 'b'",
    "set @a = 'b'",
  ]
  console.log(secrets.map((sql) => String(hasPassword(sql, dialect))).join(" "))
}

export async function run(): Promise<void> {
  show("MySQL", mysqlDialect)
  show("MariaDB", mariadbDialect)
}
