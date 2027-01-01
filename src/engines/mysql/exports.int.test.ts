// What is exported in SQL, CSV and JSON is written again as the same value, for every type of two
// versions of MySQL and two of MariaDB.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { samplesOf } from "../../../test/engines/mysql/samples.ts"
import { type Subject, withSubject } from "../../../test/engines/mysql/subject.ts"
import { readValue } from "../../../test/helpers/connection.ts"
import { onEach, useLoginServers } from "../../../test/helpers/login-servers.ts"
import type { DataService, Relation, Row, Value } from "../../core/index.ts"
import { CsvParser, csvWriter } from "../../io/csv.ts"
import { jsonWriter } from "../../io/json.ts"
import { resultColumns } from "../../io/result-columns.ts"
import { writeAll } from "../../io/rows.ts"
import { insertWriter } from "../../io/sql.ts"
import { createDataService as createMariadbData } from "../mariadb/data.ts"
import { createDataService as createMysqlData } from "./data.ts"

/** A JSON export writes this value and a NULL the same way, for every engine: SQL and CSV do not. */
const nullOfJson = "null"

/** A type of a column, and values that it holds. */
type Tested = readonly [type: string, values: readonly string[]]

/** Values that are easy to lose on the way, besides those that every type has. */
const harder: readonly Tested[] = [
  ["float", ["-0", "16777215", "1.17549435e-38"]],
  ["double", ["-0", "1.7976931348623157e+308", "5e-324"]],
  ["varchar(40)", ["NULL", "\\N", "a\r\nb\tc", 'a "b", c', "'; DROP TABLE x; --", "\u0000\u001a"]],
  ["json", ['"a \\"b\\" \\\\ c"', "12345678901234567890", "[]"]],
  ["json", [nullOfJson]],
  ["date", ["0000-00-00", "2026-02-00"]],
]

/** The value of `{"c":...}` as its text, so that no digit of a number is lost. */
function valueOfJson(line: string, isJson: boolean): Value {
  const text = line.slice('{"c":'.length, -1)
  if (isJson) {
    return text === "null" ? null : text
  }
  if (text.startsWith('"')) {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === "string" ? parsed : null
  }
  return text === "null" ? null : text
}

describe("an export", () => {
  const servers = useLoginServers((server) => {
    server.run("CREATE DATABASE shop")
  })

  /** Exports a table in each format, and writes it in its copy. Returns what is not the same. */
  async function checkTable(
    { connection, engine }: Subject,
    data: DataService,
    from: Relation,
    to: Relation,
  ): Promise<string[]> {
    const source = await data.open(connection, `SELECT c FROM ${from.name} ORDER BY id`)
    const exported: Row[] = []
    await source.readAll(async (page) => {
      exported.push(...page)
    })
    const { fields } = source
    await source.close()
    const columns = to.columns.filter(({ name }) => name === "c")
    const [column] = columns
    assert.ok(column !== undefined)
    const isJson = engine.types(connection.types).output(fields[0]?.typeOid ?? 0) === "json"

    const importAgain = async (rows: readonly Row[]) => {
      const result = await data.importRows(connection, { relation: to, columns, rows })
      assert.ok(result.ok, result.ok ? "" : result.message)
    }
    const formats: readonly (readonly [string, () => Promise<void>])[] = [
      [
        "SQL",
        async () => {
          const target = { schema: "shop", table: to.name }
          const written = [{ name: "c", typeOid: column.typeOid }]
          await connection.query(writeAll(insertWriter(written, target, engine.dialect), exported))
        },
      ],
      [
        "CSV",
        async () => {
          const parser = new CsvParser()
          const text = writeAll(csvWriter(["c"]), exported)
          await importAgain([...parser.push(text), ...parser.end()].slice(1))
        },
      ],
      [
        "JSON",
        async () => {
          const shown = resultColumns(fields, engine.types(connection.types))
          const text = writeAll(jsonWriter(shown), exported)
          const lines = text.slice(1, text.lastIndexOf("]")).split(",\n")
          await importAgain(lines.map((line): Row => [valueOfJson(line, isJson)]))
        },
      ],
    ]
    const problems: string[] = []
    for (const [format, write] of formats) {
      if (format === "JSON" && isJson && exported.some(([value]) => value === nullOfJson)) {
        continue
      }
      await connection.query(`TRUNCATE ${to.name}`)
      try {
        await write()
        // By the server, as values and as bytes: a collation finds "a" and "A" equal. Only the text
        // of -0 is not that of 0.
        const isFloat = /^(?:float|double)/.test(column.typeName)
        const sameText = isFloat ? "concat(a.c) <=> concat(b.c)" : "true"
        const different = await readValue(
          connection,
          `SELECT group_concat(concat(quote(hex(a.c)), ' became ', quote(hex(b.c))))
           FROM ${from.name} AS a LEFT JOIN ${to.name} AS b USING (id)
           WHERE b.id IS NULL OR NOT (a.c <=> b.c) OR NOT (hex(a.c) <=> hex(b.c))
             OR NOT (${sameText})`,
        )
        assert.equal(different, null)
      } catch (error) {
        problems.push(`${format}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return problems
  }

  test("is read back to the same values, for every type", async () => {
    await onEach(servers, async (server) => {
      await withSubject(server, async (subject) => {
        const { connection, catalog } = subject
        const data = server.version.isMariaDb
          ? createMariadbData(catalog)
          : createMysqlData(catalog)
        // For the dates that a strict server no longer takes.
        await connection.query("SET SESSION sql_mode = ''")
        const tables: Tested[] = [
          ...samplesOf(server).map(({ type, read, readAgain }): Tested => {
            const values: string[] = [read, readAgain]
            return [type, values]
          }),
          ...harder,
        ]
        for (const [index, [type]] of tables.entries()) {
          for (const name of [`from_${index}`, `to_${index}`]) {
            await connection.query(
              `CREATE TABLE ${name} (id INT AUTO_INCREMENT PRIMARY KEY, c ${type})`,
            )
          }
        }
        const { relations } = await catalog.refresh(connection)
        const tableOf = (name: string): Relation => {
          const relation = relations.find((one) => one.schema === "shop" && one.name === name)
          assert.ok(relation !== undefined, name)
          return relation
        }
        const failures: string[] = []
        for (const [index, [type, values]] of tables.entries()) {
          const from = tableOf(`from_${index}`)
          const columns = from.columns.filter(({ name }) => name === "c")
          const rows: Row[] = [...values.map((value): Row => [value]), [null]]
          const written = await data.importRows(connection, { relation: from, columns, rows })
          if (!written.ok) {
            failures.push(`${type}, first import: ${written.message}`)
            continue
          }
          const problems = await checkTable(subject, data, from, tableOf(`to_${index}`))
          failures.push(...problems.map((problem) => `${type}, ${problem}`))
        }
        assert.equal(failures.join("\n\n"), "")
      })
    })
  })
})
