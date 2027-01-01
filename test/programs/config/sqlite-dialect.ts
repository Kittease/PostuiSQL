// The dialect of SQLite: how it reads, splits, binds, formats and writes.
import { sqliteDialect } from "../../../src/engines/sqlite/dialect.ts"
import { typeNumbers } from "../../../src/engines/sqlite/literal.ts"
import { complete } from "../../../src/sql/complete.ts"
import { formatSql } from "../../../src/sql/format.ts"
import { bindNamedParameters } from "../../../src/sql/parameters.ts"
import { addCondition, readFilters } from "../../../src/sql/rewrite.ts"
import { splitStatements } from "../../../src/sql/statements.ts"
import { tokenize } from "../../../src/sql/tokenizer.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "quoted-identifier [a b]",
  "named-parameter @name",
  "line-comment -- é\\r, 2",
  'ddl true "" CREATE TRIGGER',
  'insert true "replace" REPLACE INTO',
  'set false "damage" PRAGMA synchronous = OFF',
  "a = ?1 AND b = ?2 OR c < ?1",
  'WHERE [a b] != -1\n  AND "é" = 9223372036854775807',
  "-9223372036854775808 '9223372036854775808' 3.0 X'ff' ('a' || char(0) || 'é')",
]

const script = `SELECT [a b], \`c\`, "d""e", ?1, :name, @name, $name, x'ff' FROM t -- é\r, 2
WHERE a!=-1 AND b->>'$.é' = ~5;
CREATE TRIGGER logged AFTER INSERT ON orders BEGIN
  UPDATE orders SET note = CASE WHEN id = 1 THEN 'a' ELSE 'b' END;
  DELETE FROM log;
END;
REPLACE INTO orders VALUES (1);
PRAGMA synchronous = OFF;
PRAGMA table_info(orders);
ATTACH 'other.db' AS other;
VACUUM INTO 'copy.db'`

export async function run(): Promise<void> {
  for (const { kind, text } of tokenize(script, sqliteDialect)) {
    if (kind !== "whitespace") {
      console.log(kind, JSON.stringify(text).slice(1, -1))
    }
  }
  for (const { kind, writes, risks, text } of splitStatements(script, sqliteDialect)) {
    console.log(kind, writes, JSON.stringify(risks.join(" ")), text)
  }
  const bound = bindNamedParameters("a = :since AND b = @status OR c < $since", sqliteDialect)
  console.log(bound.sql, bound.names.join(" "), bound.positional)
  console.log(formatSql(script, sqliteDialect))

  const filtered = addCondition(
    "SELECT * FROM main.[my orders] WHERE [a b] != -1",
    {
      kind: "column",
      column: "é",
      operator: "=",
      values: ["9223372036854775807"],
      typeOid: typeNumbers.integer,
    },
    sqliteDialect,
  )
  console.log(filtered)
  console.log(JSON.stringify(readFilters(filtered, sqliteDialect)))

  const { integer, real, blob, text } = typeNumbers
  const values: [value: string, type: number][] = [
    ["-9223372036854775808", integer],
    ["9223372036854775808", integer],
    ["3", real],
    ["\\xff", blob],
    ["a\0é", text],
  ]
  console.log(values.map(([value, type]) => sqliteDialect.literal(value, type, "change")).join(" "))
  for (const sql of ["PRAGMA jour", "EXPLAIN QUERY PLAN ", "SELECT * FROM a ORDER BY b NU"]) {
    const { suggestions } = complete(sql, sql.length, null, sqliteDialect)
    console.log(sql, suggestions.map((one) => one.text).join(", "))
  }
}
