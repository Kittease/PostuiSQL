// What `record-usage.ts` does with PostuiSQL, for the usage profile: a day of work on each engine, the
// scenarios of `npm run bench`, and the commands of scripts.
//
// What no scenario does is compiled to be small instead of fast. A new screen or command that should
// be fast needs a few keys here.
import { join } from "node:path"
import type { Terminal } from "./usage-terminal.ts"

const esc = "\x1b"
const enter = "\r"
const tab = "\t"
const ctrl = (letter: string) => String.fromCharCode(letter.charCodeAt(0) & 31)

/** The files of the `.postuisql/` directory that the scenarios use. Their SQL suits every engine. */
export const usageFiles: Readonly<Record<string, string>> = {
  "queries/orders-by-status.sql": `-- @title Orders by status
-- @param least = 1
-- @chart bar x=status y=orders,total
SELECT status, count(*) AS orders, sum(total) AS total
FROM orders WHERE id >= :least GROUP BY status ORDER BY status;
`,
  "signups.csv": `email\n${Array.from({ length: 2000 }, (_, row) => `ada-${row}@example.com\n`).join("")}`,
  "reports/shop.toml": `title = "Shop"

[[blocks]]
title = "Orders"
sql = "SELECT count(*) AS orders, 10000 AS earlier FROM orders"
type = "value"
y = ["orders", "earlier"]
row = 1

[[blocks]]
title = "Shares"
sql = "SELECT status, count(*) AS orders FROM orders GROUP BY status"
type = "hbar-stacked"
x = "status"
y = "orders"
row = 1

[[blocks]]
title = "Customers"
sql = "SELECT country, status, count(*) AS n FROM orders JOIN customers ON customers.id = customer_id GROUP BY country, status ORDER BY country, status"
type = "stacked-bar"
x = "country"
y = "n"
series = "status"
row = 2

[[blocks]]
title = "Totals"
sql = "SELECT created_at, total FROM orders ORDER BY created_at LIMIT 2000"
type = "line"
x = "created_at"
y = "total"
row = 3

[[blocks]]
title = "Area"
sql = "SELECT id, total, customer_id FROM orders ORDER BY id LIMIT 2000"
type = "area"
x = "id"
y = ["total", "customer_id"]
row = 3

[[blocks]]
title = "Rows"
sql = "SELECT * FROM orders ORDER BY id LIMIT 2000"
type = "table"
row = 4
`,
}

/** A block with as many rows as a report reads. */
function largeBlock(type: "line" | "area" | "bar" | "table", row: number): string {
  return `
[[blocks]]
title = "${type}"
sql = "SELECT 'e' || id / 5 AS at, id * 7919 % 1000 AS n, 'k' || id % 5 AS kind FROM audit.events ORDER BY id LIMIT 10000"
type = "${type}"
${type === "table" ? "" : 'x = "at"\ny = "n"\nseries = "kind"\n'}row = ${row}
`
}

/** The same for the large table, which is only on PostgreSQL. */
export const largeFiles: Readonly<Record<string, string>> = {
  "reports/large.toml": `title = "Large"
${largeBlock("line", 1)}${largeBlock("area", 2)}${largeBlock("bar", 3)}${largeBlock("table", 4)}`,
}

/**
 * Opens a table from the Schema panel. A server of MySQL or MariaDB also shows the databases of every
 * other checkout, and the seed that they copy, where a table has the same name. The search starts
 * from the top, where the one of the connection is, and nothing goes on when it found another.
 */
async function openTable(ui: Terminal, schema: string, name: string): Promise<void> {
  await ui.press(`g2gg/${name}${enter}`)
  await ui.press(enter)
  await ui.shows(new RegExp(` › ${schema}\\.${name} `))
  await ui.shows(/ row \d+ of /)
}

/** Writes a statement in an empty buffer, as it is typed. */
async function writeQuery(ui: Terminal, sql: string): Promise<void> {
  await ui.press(`:new${enter}`)
  await ui.press("g5i")
  for (const [index, line] of sql.split("\n").entries()) {
    // Escape closes the suggestions, which would take Enter, and leaves the insert mode.
    await ui.press(index === 0 ? line : `o${line}`)
    await ui.press(esc)
    await ui.press(esc)
  }
}

/**
 * Browses, changes and queries a shop that can be written to. It works on every engine.
 *
 * @param schema where the tables are. It belongs to this run, since rows are written there.
 * @param directory for the files it exports.
 */
export async function workInShop(ui: Terminal, schema: string, directory: string): Promise<void> {
  await ui.shows(/○ shop/)
  await ui.press(`g1${enter}`)
  await ui.shows(/type_samples/)

  // The rows: move, search, sort and filter.
  await openTable(ui, schema, "orders")
  await ui.press("jjjjjkkllllhh$0")
  await ui.press(ctrl("d").repeat(20) + ctrl("u").repeat(10) + ctrl("f") + ctrl("b"))
  await ui.press("Ggg")
  await ui.press(`/paid${enter}nnN${esc}`)
  await ui.press("K")
  await ui.press(esc)
  await ui.press("ggj02lf")
  await ui.shows(/WHERE/)
  await ui.press("ls")
  await ui.press("s")
  await ui.shows(/ORDER BY/)
  await ui.press(`Fa/id${enter}${enter}`)
  await ui.press(`llll${tab}100${enter}`)
  await ui.press(enter)
  await ui.shows(/100/)
  await ui.press("X")
  await ui.press("$<<>>>z=zc")
  await ui.press(`zo${enter}`)
  await ui.press("0lgd")
  await ui.press(ctrl("o"))
  await ui.press("gr")
  await ui.press(esc)

  // The queue: an edit, a new row, a deleted one and a copy, then all of them on the server.
  await openTable(ui, schema, "orders")
  await ui.press(`gg02li${ctrl("u")}`)
  await ui.press(`refunded${enter}`)
  await ui.press("o0li")
  await ui.press(`${ctrl("u")}17${tab}`)
  await ui.press(`${ctrl("u")}paid${tab}`)
  await ui.press(`${ctrl("u")}12.50${enter}`)
  await ui.press("jjjdd")
  await ui.press("jyy")
  await ui.press(`${esc}p`)
  await ui.press(`u${ctrl("r")}`)
  await ui.press("g3jk")
  await ui.press("a")
  await ui.shows(/Review \d+ changes/)
  await ui.press("jjkGgg")
  await ui.press(enter)
  await ui.shows(/changes applied/)
  await ui.press("g6 j jV jj")
  await ui.press(`yy${esc}`)

  // A file of rows.
  await openTable(ui, schema, "newsletter_signups")
  await ui.press(`:import ${join(directory, ".postuisql", "signups.csv")}${enter}`)
  await ui.press(enter)
  await ui.shows(/2,?000 rows/)
  await openTable(ui, schema, "orders")

  // The structure, the DDL and the relations of the table.
  for (let tabs = 0; tabs < 5; tabs++) {
    await ui.press("]")
    await ui.press("jjkllhD")
    await ui.press("jjkD")
  }

  // SQL: suggestions, motions, the plan, the chart and a file.
  await writeQuery(
    ui,
    "select o.id, o.status, o.total, c.country\nfrom orders o\njoin customers c on c.id = o.customer_id\nwhere o.total > 20\norder by o.id limit 500",
  )
  await ui.press("ggwwbe$0^jjkkfo;,yyPddu")
  await ui.press(`${ctrl("r")}gg0cwselect${esc}vlljy${esc}Vj${esc}`)
  await ui.press(`/orders${enter}nN${esc}`)
  await ui.press(`:format${enter}`)
  await ui.press(`:run${enter}`)
  await ui.shows(/country/)
  await ui.press("g6jjjlll")
  for (const format of ["csv", "json", "sql"]) {
    await ui.press(`:export ${format} ${join(directory, `orders.${format}`)}${enter}`)
    if (format === "sql") {
      // It asks for the name of the table to write.
      await ui.press(enter)
    }
  }
  await ui.press(`:explain${enter}`)
  await ui.press("jjjkk")
  await ui.press(`:explain analyze${enter}`)
  await ui.press("jjjkk")
  await ui.press(`:ls${enter}`)
  await ui.press(esc)
  await ui.press("gtgT")
  await ui.press(`:history${enter}`)
  await ui.press(`orders${esc}`)

  // A saved query with a chart, and a report.
  await ui.press(`g4/orders-by${enter}`)
  await ui.press(enter)
  await ui.press(enter)
  await ui.press("g6c")
  await ui.press(esc)
  await ui.press(`:report shop${enter}`)
  await ui.shows(/Shares/)
  await ui.press("ljjhkjz")
  await ui.press("nnppp")
  await ui.press(esc)
  await ui.press("r")
  await ui.press(esc)

  // The panels, the help, the messages and the themes.
  await ui.press(`g1${tab}${tab}+`)
  await ui.press(`+${ctrl("w")}>${ctrl("w")}<${ctrl("w")}=`)
  await ui.press(`${ctrl("w")}s${ctrl("w")}s`)
  await ui.press(`?jj${ctrl("d")}k/filter`)
  await ui.press(`${enter}${esc}${esc}`)
  await ui.press("g<")
  await ui.press(`jk${esc}`)
  await ui.press(`:theme${enter}`)
  await ui.press("jjk")
  await ui.press(esc)
  await ui.press("g1e")
  await ui.press(`${tab}${tab}${esc}`)

  // A second connection beside the first one.
  await ui.press("g1Go")
  await ui.shows(/● spare/)
  await ui.shows(/type_samples/)
  await openTable(ui, schema, "customers")
  await ui.press("gsgsgS2gs")
  await ui.press("g1Gx")
  await ui.shows(/○ spare/)
  await ui.press(`:q!${enter}`)
  await ui.end()
}

/** Many statements, as in a file of queries. */
function statements(lines: number): string {
  const statement = [
    "SELECT o.id, o.status, sum(i.quantity * i.unit_price) AS total -- what was ordered",
    "FROM public.orders o JOIN public.order_items i ON i.order_id = o.id",
    "WHERE o.status IN ('paid', 'shipped') AND o.created_at >= '2026-01-01'",
    "GROUP BY o.id, o.status;",
  ]
  return Array.from({ length: lines }, (_, line) => statement[line % 4] ?? "").join("\n")
}

/** One statement, as in a file of data. */
function insert(lines: number): string {
  const rows = Array.from(
    { length: lines - 1 },
    (_, row) => `  (${row}, 'ada-${row}@example.com', 'Ada', now(), NULL)`,
  )
  return ["INSERT INTO public.customers VALUES", rows.join(",\n")].join("\n")
}

/** What `npm run bench` measures, on the large table of PostgreSQL. */
export async function workWithMuch(ui: Terminal): Promise<void> {
  await ui.shows(/type_samples/)
  await openTable(ui, "audit", "events")
  await ui.press(ctrl("d").repeat(300))
  await ui.press("G")
  await ui.shows(/row 1,?000,?000 of/)
  await ui.press("gg")
  for (let round = 0; round < 40; round++) {
    await ui.press("20000j")
  }
  for (let round = 0; round < 10; round++) {
    await ui.press(`?jj${ctrl("d")}kq`)
  }
  await openTable(ui, "public", "orders")
  for (let round = 0; round < 10; round++) {
    await ui.press("ggj02lf")
    await ui.press("X")
  }
  for (const text of [statements(5000), insert(2000)]) {
    await ui.press(`:new${enter}`)
    await ui.press("g5i")
    await ui.paste(text)
    await ui.press(`${esc}1000Go`)
    await ui.press("SELECT c.id, c.email FROM public.customers c WHERE c.country = 'FR' ")
    await ui.press(esc)
    await ui.press(esc)
    // Text objects, the last change again and a register, then the whole statement.
    for (let round = 0; round < 3; round++) {
      await ui.press("1001G0wciwx")
      await ui.press(esc)
      await ui.press(esc)
      await ui.press(`w.vis${esc}`)
      await ui.press(`1002G0f(lvi(${esc}viw${esc}~`)
      await ui.press('"ayy"apJu')
      await ui.press("dasu")
    }
  }
  // Each block alone on the screen, then the rows of the last one.
  await ui.press(`:report large${enter}`)
  await ui.shows(/4 blocks · refreshed/)
  await ui.press("z")
  for (let round = 0; round < 20; round++) {
    await ui.press("n")
    await ui.press("p")
  }
  await ui.press("3n")
  for (let round = 0; round < 20; round++) {
    await ui.press("j")
  }
  await ui.press(esc)
  await ui.press(`:q!${enter}`)
  await ui.end()
}

/** The command lines that scripts and agents use, on the profile `shop`. */
export const usageCommands: readonly (readonly string[])[] = [
  ["--version"],
  ["--help"],
  ["query", "--help"],
  ["commands", "--format", "json"],
  ["agent-guide"],
  ["profiles", "list"],
  ["profiles", "show", "shop", "--format", "json"],
  ["schema", "list", "shop"],
  ["schema", "list", "shop", "--format", "json"],
  ["schema", "show", "shop", "orders"],
  ["schema", "show", "shop", "orders", "--format", "json"],
  ["query", "shop", "SELECT * FROM orders ORDER BY id LIMIT 1000"],
  ["query", "shop", "SELECT * FROM orders ORDER BY id LIMIT 1000", "--format", "json"],
  ["query", "shop", "SELECT * FROM orders ORDER BY id", "--format", "csv"],
  ["query", "shop", "SELECT * FROM type_samples", "--format", "json"],
  ["query", "shop", "SELECT total FROM orders WHERE id = :id", "--param", "id=42", "--summary"],
  ["query", "shop", "UPDATE orders SET total = 5 WHERE id = 43", "--write"],
  ["snippets", "list"],
  ["snippets", "show", "orders-by-status"],
  ["snippets", "run", "orders-by-status", "--profile", "shop", "--format", "json"],
  ["reports", "list"],
  ["reports", "show", "shop"],
  ["reports", "run", "shop", "--profile", "shop", "--format", "json"],
]
