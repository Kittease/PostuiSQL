import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { describe, test } from "node:test"
import { timeLimit } from "../../test/helpers/speed.ts"
import { formatLines, formatSql } from "./format.ts"
import { tokenize } from "./tokenizer.ts"

interface Fixture {
  name: string
  before: string
  after: string
}

const fixtures: Fixture[] = [
  {
    name: "one line per clause, keywords in upper case",
    before:
      "select id,status from public.orders where total>100 group by 1 , 2 having count(*)>1 order by id desc nulls last limit 10 offset 5;",
    after: `SELECT id, status
FROM public.orders
WHERE total > 100
GROUP BY 1, 2
HAVING count(*) > 1
ORDER BY id DESC NULLS LAST
LIMIT 10
OFFSET 5;`,
  },
  {
    name: "a formatted snippet does not change",
    before: `-- @title Revenue by month
-- @param since date = 2026-01-01

SELECT to_char(created_at, 'Mon') AS month, sum(total) AS revenue
FROM public.orders
WHERE created_at >= :since
GROUP BY 1;
`,
    after: `-- @title Revenue by month
-- @param since date = 2026-01-01

SELECT to_char(created_at, 'Mon') AS month, sum(total) AS revenue
FROM public.orders
WHERE created_at >= :since
GROUP BY 1;
`,
  },
  {
    name: "a list that is too long has one item per line",
    before:
      "select o.id, o.customer_id, o.status, o.total, o.created_at, o.updated_at, o.notes from orders o",
    after: `SELECT
  o.id,
  o.customer_id,
  o.status,
  o.total,
  o.created_at,
  o.updated_at,
  o.notes
FROM orders o`,
  },
  {
    name: "joins",
    before: `select * from orders o join customers c on c.id=o.customer_id left outer join items i using (order_id)
natural join x cross join lateral f(o.id) as g(a, b)
inner join addresses a on a.customer_id = c.id and a.kind = 'shipping' and a.valid_from between o.created_at and now()`,
    after: `SELECT *
FROM orders o
JOIN customers c ON c.id = o.customer_id
LEFT OUTER JOIN items i USING (order_id)
NATURAL JOIN x
CROSS JOIN LATERAL f(o.id) AS g(a, b)
INNER JOIN addresses a ON a.customer_id = c.id
  AND a.kind = 'shipping'
  AND a.valid_from BETWEEN o.created_at AND now()`,
  },
  {
    name: "AND and OR are aligned, but not the AND of BETWEEN",
    before:
      "select 1 from t where a = 1 and b between 2 and 3 or c is not distinct from d and (e or f)",
    after: `SELECT 1
FROM t
WHERE a = 1
  AND b BETWEEN 2 AND 3
  OR c IS NOT DISTINCT FROM d
  AND (e OR f)`,
  },
  {
    name: "conditions in brackets that are too long",
    before:
      "select 1 from t where a and (status = 'waiting for payment' or status = 'waiting for stock' or status = 'late')",
    after: `SELECT 1
FROM t
WHERE a
  AND (
    status = 'waiting for payment'
    OR status = 'waiting for stock'
    OR status = 'late'
  )`,
  },
  {
    name: "common table expressions",
    before:
      "with recursive t(n) as (values (1) union all select n+1 from t where n<100), big as not materialized (select n from t) select sum(n) from big",
    after: `WITH RECURSIVE t (n) AS (
  VALUES (1)
  UNION ALL
  SELECT n + 1
  FROM t
  WHERE n < 100
),
big AS NOT MATERIALIZED (
  SELECT n
  FROM t
)
SELECT sum(n)
FROM big`,
  },
  {
    name: "a common table expression that writes",
    before:
      "with gone as (delete from a using b where a.id = b.id returning a.*) insert into c select * from gone",
    after: `WITH gone AS (
  DELETE FROM a
  USING b
  WHERE a.id = b.id
  RETURNING a.*
)
INSERT INTO c
SELECT *
FROM gone`,
  },
  {
    name: "CASE on one line when it fits",
    before: "select case when a>1 then 'x' else 'y' end as size, case b when 1 then 2 end from t",
    after: `SELECT CASE WHEN a > 1 THEN 'x' ELSE 'y' END AS size, CASE b WHEN 1 THEN 2 END
FROM t`,
  },
  {
    name: "CASE on several lines",
    before:
      "select id, case when total > 1000 then 'large order' when total > 100 then 'medium order' else 'small' end as size from orders order by case status when 'waiting for payment' then 1 when 'waiting for stock' then 2 else 3 end",
    after: `SELECT
  id,
  CASE
    WHEN total > 1000 THEN 'large order'
    WHEN total > 100 THEN 'medium order'
    ELSE 'small'
  END AS size
FROM orders
ORDER BY CASE status
  WHEN 'waiting for payment' THEN 1
  WHEN 'waiting for stock' THEN 2
  ELSE 3
END`,
  },
  {
    name: "sub-selects",
    before:
      "select a, (select max(x) from u where u.id = t.id) as top from (select * from v) t where id in (select id from w) and exists (select 1)",
    after: `SELECT
  a,
  (
    SELECT max(x)
    FROM u
    WHERE u.id = t.id
  ) AS top
FROM (
  SELECT *
  FROM v
) t
WHERE id IN (
    SELECT id
    FROM w
  )
  AND EXISTS (SELECT 1)`,
  },
  {
    name: "set operations",
    before: "(select 1) union all (select a from b) except select 2 order by 1",
    after: `(SELECT 1)
UNION ALL
(
  SELECT a
  FROM b
)
EXCEPT
SELECT 2
ORDER BY 1`,
  },
  {
    name: "INSERT ... VALUES",
    before:
      "insert into orders(customer_id,status,total) values (1,'paid',-12.5),(2,'shipped',80) returning id",
    after: `INSERT INTO orders (customer_id, status, total)
VALUES (1, 'paid', -12.5), (2, 'shipped', 80)
RETURNING id`,
  },
  {
    name: "INSERT with a row per line",
    before:
      "insert into orders (customer_id, status, created_at) values (1, 'waiting for payment', now()), (2, 'shipped', now()), (3, 'late', null)",
    after: `INSERT INTO orders (customer_id, status, created_at)
VALUES
  (1, 'waiting for payment', now()),
  (2, 'shipped', now()),
  (3, 'late', NULL)`,
  },
  {
    name: "INSERT ... ON CONFLICT",
    before:
      "insert into t (a, b) select a, b from u on conflict (a) where b > 0 do update set b = excluded.b, c = default where t.b is null",
    after: `INSERT INTO t (a, b)
SELECT a, b
FROM u
ON CONFLICT (a) WHERE b > 0 DO UPDATE
SET b = excluded.b, c = DEFAULT
WHERE t.b IS NULL`,
  },
  {
    name: "UPDATE ... SET",
    before:
      "update orders set status='paid',total=(select sum(price) from items where order_id=orders.id) from customers c where c.id=customer_id and id=$1",
    after: `UPDATE orders
SET
  status = 'paid',
  total = (
    SELECT sum(price)
    FROM items
    WHERE order_id = orders.id
  )
FROM customers c
WHERE c.id = customer_id
  AND id = $1`,
  },
  {
    name: "MERGE",
    before:
      "merge into t using s on t.id=s.id when matched and s.gone then delete when matched then update set a=s.a when not matched then insert (id,a) values (s.id,s.a)",
    after: `MERGE INTO t
USING s ON t.id = s.id
WHEN MATCHED AND s.gone THEN DELETE
WHEN MATCHED THEN UPDATE SET a = s.a
WHEN NOT MATCHED THEN INSERT (id, a) VALUES (s.id, s.a)`,
  },
  {
    name: "comments keep their place",
    before: `-- all of them
select a, -- the first
b /* the second */, c
  -- where from
from t -- a table
where a = 1 -- one
/* and
     two */
and b = 2; -- done
-- bye`,
    after: `-- all of them
SELECT
  a, -- the first
  b /* the second */,
  c
-- where from
FROM t -- a table
WHERE a = 1 -- one
  /* and
     two */
  AND b = 2; -- done
-- bye`,
  },
  {
    name: "commas after comments",
    before: "select a -- first\n, b -- second\n, c from t",
    after: `SELECT
  a -- first
  , b -- second
  , c
FROM t`,
  },
  {
    name: "a hint stays after its keyword",
    before:
      "select /*+ SeqScan(t) */ a_rather_long_column_name, another_long_column_name, /* c */ one_more from t",
    after: `SELECT /*+ SeqScan(t) */
  a_rather_long_column_name,
  another_long_column_name,
  /* c */ one_more
FROM t`,
  },
  {
    name: "window functions and filters",
    before:
      "select row_number() over (partition by customer_id order by created_at desc rows between unbounded preceding and current row) as position, count(*) filter (where status = 'paid') over w from orders window w as (order by id)",
    after: `SELECT
  row_number() OVER (
    PARTITION BY customer_id
    ORDER BY created_at DESC
    ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
  ) AS position,
  count(*) FILTER (WHERE status = 'paid') OVER w
FROM orders
WINDOW w AS (ORDER BY id)`,
  },
  {
    name: "a long list of values fills its lines",
    before: `select * from t where id in (${Array.from({ length: 30 }, (_, index) => index + 1).join(",")})`,
    after: `SELECT *
FROM t
WHERE id IN (
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22,
  23, 24, 25, 26, 27, 28, 29, 30
)`,
  },
  {
    name: "brackets around one plain expression stay on a line",
    before:
      "create unique index mv_product_sales_product_id_idx on public.mv_product_sales_of_the_year (product_id)",
    after:
      "CREATE UNIQUE INDEX mv_product_sales_product_id_idx ON public.mv_product_sales_of_the_year (product_id)",
  },
  {
    name: "operators",
    before:
      "select -1, - -1, a - 1, a*-b, -(a), a ->>'b', x :: int [], a [1], a[1:2], a[1: n], a[1:n], t . *, extract(epoch from ts), interval '1 day', array [1,2] from t",
    after: `SELECT
  -1,
  - -1,
  a - 1,
  a * -b,
  -(a),
  a ->> 'b',
  x::int[],
  a[1],
  a[1:2],
  a[1: n],
  a[1:n],
  t.*,
  extract(epoch FROM ts),
  interval '1 day',
  ARRAY[1, 2]
FROM t`,
  },
  {
    name: "a string continued on the next line",
    before: "select 'a'\n   'b', E'c' -- d\n 'e\\'' from t",
    after: `SELECT
  'a'
    'b',
  E'c' -- d
    'e\\''
FROM t`,
  },
  {
    name: "a column named like a keyword after AS",
    before: "select a as first, b as from, cast(c as text) from t",
    after: `SELECT a AS first, b AS from, CAST(c AS text)
FROM t`,
  },
  {
    name: "blank lines between statements, at most one",
    before: "\n\nselect 1; select 2;\n\n\n\nselect 3\n\n",
    after: "SELECT 1;\nSELECT 2;\n\nSELECT 3\n",
  },
  {
    name: "CREATE TABLE",
    before:
      "create table if not exists t(id int primary key,price numeric(10,2) default 0,check (price>=0),owner int references users (id) on delete set null)",
    after: `CREATE TABLE IF NOT EXISTS t (
  id int PRIMARY KEY,
  price numeric(10, 2) DEFAULT 0,
  CHECK (price >= 0),
  owner int REFERENCES users (id) ON DELETE SET NULL
)`,
  },
  {
    name: "other statements keep their lines",
    before: `create trigger x before update on t
        for each row execute function f();
alter table t
add column a int, drop column b;
grant select, update on t to someone;
set search_path to a;`,
    after: `CREATE TRIGGER x BEFORE UPDATE ON t
  FOR EACH ROW EXECUTE FUNCTION f();
ALTER TABLE t
  ADD COLUMN a int, DROP COLUMN b;
GRANT SELECT, UPDATE ON t TO someone;
SET search_path TO a;`,
  },
  {
    name: "queries inside other statements",
    before:
      "explain (analyze, verbose) select a from t; create view v as select a from t with no data; copy (select a from t) to stdout",
    after: `EXPLAIN (ANALYZE, VERBOSE)
SELECT a
FROM t;
CREATE VIEW v AS
SELECT a
FROM t
WITH no data;
COPY (
  SELECT a
  FROM t
) TO stdout`,
  },
  {
    name: "the body of a function is a string",
    before:
      "create function f(a int) returns int language plpgsql as $$\nbegin\n  return  a;\nend $$; select 1",
    after:
      "CREATE FUNCTION f(a int) RETURNS int language plpgsql AS $$\nbegin\n  return  a;\nend $$;\nSELECT 1",
  },
  {
    name: "a bracket or CASE without its end",
    before: "select count( from t where a = 1; select case when a from t; select a) from t",
    after: `SELECT count(
FROM t
WHERE a = 1;
SELECT CASE WHEN a
FROM t;
SELECT a)
FROM t`,
  },
  {
    name: "a string without its end",
    before: "select a from t where b = 'abc\n  and  c",
    after: "SELECT a\nFROM t\nWHERE b = 'abc\n  and  c",
  },
  { name: "nothing but spaces", before: " \n\n ", after: "" },
  {
    name: "Windows line breaks",
    before: "select a\r\nfrom t\r\n",
    after: "SELECT a\r\nFROM t\r\n",
  },
]

/** The seed of the development database: real SQL that nobody wrote for the formatter. */
const seed = new URL("../../seed/", import.meta.url)
const texts: [string, string][] = [
  ...fixtures.map(({ name, before }): [string, string] => [name, before]),
  ...readdirSync(seed)
    .filter((file) => file.endsWith(".sql"))
    .map((file): [string, string] => [file, readFileSync(new URL(file, seed), "utf8")]),
]

/** What formatting must not change: every token but whitespace, whatever the case of keywords. */
function meaning(sql: string): string[] {
  return tokenize(sql)
    .filter((token) => token.kind !== "whitespace")
    .map(({ kind, text }) => `${kind} ${kind === "keyword" ? text.toLowerCase() : text}`)
}

/** `sql` with some of its lines formatted. */
function withLines(sql: string, first: number, last: number): string {
  const newline = sql.includes("\r\n") ? "\r\n" : "\n"
  const lines = sql.split(newline)
  lines.splice(first, last - first + 1, formatLines(sql, first, last))
  return lines.join(newline)
}

describe("fixtures", () => {
  for (const { name, before, after } of fixtures) {
    test(name, () => assert.equal(formatSql(before), after))
  }
})

describe("on any text", () => {
  for (const [name, sql] of texts) {
    test(`${name}: formatting twice changes nothing more`, () => {
      const once = formatSql(sql)
      assert.equal(formatSql(once), once)
    })

    test(`${name}: the tokens stay`, () => {
      assert.deepEqual(meaning(formatSql(sql)), meaning(sql))
    })
  }

  test("any sequence of SQL fragments", () => {
    const fragments =
      "select from where and or between case when then else end ( ) ( ) [ ] , , ; . .. :: : :n $1 1 'a' 'b' E'c' ' a b \"q\" - + * = @ /*x*/ /* insert into values update set delete merge using on conflict do with as join left union all group order by create table view explain filter over partition not is distinct for { \\ a_name_that_is_long_enough_to_fill_a_line"
        .split(" ")
        .concat("--c\n", "\n", "\n\n")
    const spaces = ["", " ", " ", " ", "\n", "\n\n\n"]
    // A fixed linear congruential generator: a failure can be replayed.
    let state = 1
    const pick = (list: string[]): string => {
      state = (state * 1103515245 + 12345) % 2147483648
      return list[Math.floor((state / 2147483648) * list.length)] ?? ""
    }
    for (let round = 0; round < 5000; round += 1) {
      let sql = ""
      for (let count = 0; count < 25; count += 1) sql += pick(fragments) + pick(spaces)
      const once = formatSql(sql)
      assert.deepEqual(meaning(once), meaning(sql), JSON.stringify(sql))
      assert.equal(formatSql(once), once, JSON.stringify(sql))
      const last = sql.split("\n").length - 1
      const middle = Math.floor(last / 2)
      assert.deepEqual(meaning(withLines(sql, middle, last)), meaning(sql), JSON.stringify(sql))
    }
  })

  test("brackets nested deeper than the stack allows", () => {
    const depth = 20_000
    const sql = `SELECT ${"(".repeat(depth)}1${")".repeat(depth)}`
    assert.deepEqual(meaning(formatSql(sql)), meaning(sql))
  })
})

describe("a range of lines", () => {
  const sql = `select a, b
from t
where x = 1 and y = 2
and z in (
select z
from u
)
  limit   1`

  test("only its lines change", () => {
    assert.equal(
      withLines(sql, 2, 2),
      `select a, b
from t
WHERE x = 1
  AND y = 2
and z in (
select z
from u
)
  limit   1`,
    )
  })

  test("its indentation is that of the whole query", () => {
    assert.equal(formatLines(sql, 3, 6), "  AND z IN (\n    SELECT z\n    FROM u\n  )")
    assert.equal(formatLines(sql, 5, 5), "    FROM u")
  })

  test("its first line stays the start of a line", () => {
    assert.equal(formatLines("select a,\nb,\nc from t", 1, 1), "  b,")
  })

  test("all the lines give the same as the whole text", () => {
    for (const { name, before, after } of fixtures) {
      const last = before.split("\n").length - 1
      assert.equal(formatLines(before, 0, last), after, name)
    }
  })

  test("the tokens stay and a second time changes nothing, for every range of every fixture", () => {
    for (const { name, before } of fixtures) {
      const count = before.split("\n").length
      for (let first = 0; first < count; first += 1) {
        for (let last = first; last < count; last += 1) {
          const message = `${name}, lines ${first} to ${last}`
          const text = formatLines(before, first, last)
          const whole = withLines(before, first, last)
          assert.deepEqual(meaning(whole), meaning(before), message)
          const end = first + text.split("\n").length - 1
          assert.equal(formatLines(whole, first, end), text, message)
        }
      }
    }
  })

  test("the inside of a string or comment does not change", () => {
    const text = "select 'a\n   and  b\n c' , d,e\n/* x\n   from  y */ from t"
    assert.equal(formatLines(text, 1, 1), "   and  b")
    assert.equal(formatLines(text, 2, 2), " c', d, e")
    assert.equal(formatLines(text, 4, 4), "   from  y */ FROM t")
  })

  test("blank lines at its ends stay, without their spaces", () => {
    assert.equal(formatLines("select 1;\n  \nselect 2;\n \nselect 3", 1, 3), "\nSELECT 2;\n")
    assert.equal(formatLines("select 1\n  \n", 1, 1), "")
  })

  test("lines that do not exist", () => {
    assert.equal(formatLines(sql, 20, 30), "")
    assert.equal(formatLines(sql, 7, 99), "LIMIT 1")
    assert.equal(formatLines(sql, 3, 2), "")
  })
})

test("formats 100 KB fast enough to be typed", () => {
  const sql = "select a, b from t where x = 1 and y in (select z from q);\n".repeat(1700)
  let best = Number.POSITIVE_INFINITY
  for (let run = 0; run < 5; run += 1) {
    const start = performance.now()
    formatSql(sql)
    best = Math.min(best, performance.now() - start)
  }
  assert.ok(best < timeLimit(500), `took ${best} ms`)
})
