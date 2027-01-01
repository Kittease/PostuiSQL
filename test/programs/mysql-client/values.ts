// Prints what the types of MySQL and MariaDB make of values, without a server: the bytes that are read,
// the texts that are typed, and the SQL that writes and compares them.
import type { Value } from "../../../src/core/index.ts"
import { type Part, render } from "../../../src/db/change-parts.ts"
import { mariadbDialect } from "../../../src/engines/mariadb/dialect.ts"
import { mariadbTypes } from "../../../src/engines/mariadb/types.ts"
import { PacketReader } from "../../../src/engines/mysql/client/bytes.ts"
import { readComparedColumns } from "../../../src/engines/mysql/client/compared-columns.ts"
import { declareColumn, toField } from "../../../src/engines/mysql/client/origins.ts"
import type { ColumnPacket } from "../../../src/engines/mysql/client/packets.ts"
import { readBinaryRow } from "../../../src/engines/mysql/client/values.ts"
import { mysqlDialect } from "../../../src/engines/mysql/dialect.ts"
import { typeNumberOf } from "../../../src/engines/mysql/type-numbers.ts"
import { mysqlTypes } from "../../../src/engines/mysql/types.ts"
import {
  assignedParts,
  sameKeyParts,
  sameValueParts,
} from "../../../src/engines/mysql/value-parts.ts"

export const expected = [
  "float: 0.1, 16777216, 3.4028235e+38, 1.4013e-45, -0.33333334",
  "float(7,2): 1.50",
  "int(5) unsigned zerofill: 00042",
  "tinyint(1): t, f, 5",
  "year: 0000",
  "point: \\x0102",
  "size: enum(small, big), before the catalog: none",
  'int "007" is 7',
  'int "abc" InvalidValueError: "abc" is not a valid int. Write a whole number, such as 42.',
  'tinyint(1) "YES" is t',
  'float "1e39" InvalidValueError: "1e39" is out of range for float. Write a number that is closer to zero.',
  "set('a','b','c') \"c, a\" is a,c",
  'datetime "2026-1-2 3:04" is 2026-01-02 03:04:00',
  "decimal(10,2), varchar(20), mediumtext, bigint unsigned",
  "float: ? [0.1], c = ? [0.10000000149011612], c <=> ? [0.10000000149011612]",
  "blob: UNHEX(?) [00ff], c = UNHEX(?) [00ff], c <=> UNHEX(?) [00ff]",
  "json: ? [[1]], c = ? [[1]], CONVERT(c USING utf8mb4) <=> CAST(? AS BINARY) [[1]]",
  "bit(3): CAST(CONV(?, 2, 10) AS UNSIGNED) [101], c = CAST(CONV(?, 2, 10) AS UNSIGNED) [101], c <=> CAST(CONV(?, 2, 10) AS UNSIGNED) [101]",
  "compared in orders o: o.id, none, name",
]

function column(name: string, type: number, changes: Partial<ColumnPacket> = {}): ColumnPacket {
  return {
    schema: "shop",
    table: "things",
    originalTable: "things",
    name,
    originalName: name,
    extendedType: "",
    charset: changes.charset ?? 63,
    length: changes.length ?? 11,
    type,
    flags: changes.flags ?? 0,
    decimals: changes.decimals ?? 0,
  }
}

/** Reads values of one type, each in a row of its own. */
function readAll(packet: ColumnPacket, values: readonly Buffer[]): string {
  return values
    .map((bytes) => {
      const row = readBinaryRow(new PacketReader(Buffer.concat([Buffer.from([0, 0]), bytes])), [
        packet,
      ])
      return String(row[0])
    })
    .join(", ")
}

function float(value: number): Buffer {
  const bytes = Buffer.alloc(4)
  bytes.writeFloatLE(value, 0)
  return bytes
}

function printReads(): void {
  const floats = [0.1, 16777216, 3.4028234e38, 1e-45, -1 / 3].map(float)
  console.log(`float: ${readAll(column("f", 4, { decimals: 31 }), floats)}`)
  console.log(`float(7,2): ${readAll(column("f", 4, { decimals: 2 }), [float(1.5)])}`)
  const zeros = column("z", 3, { length: 5, flags: 0x60 })
  console.log(`int(5) unsigned zerofill: ${readAll(zeros, [Buffer.from([42, 0, 0, 0])])}`)
  const small = [1, 0, 5].map((value) => Buffer.from([value]))
  console.log(`tinyint(1): ${readAll(column("b", 1, { length: 1 }), small)}`)
  console.log(`year: ${readAll(column("y", 13), [Buffer.from([0, 0])])}`)
  console.log(`point: ${readAll(column("p", 255), [Buffer.from([2, 1, 2])])}`)
  const size = column("size", 254, { flags: 0x100, charset: 45 })
  const types = mysqlTypes()
  const before = types.labels(toField(size).typeOid)?.join(", ") ?? "none"
  declareColumn("shop", "things", "size", "enum('small','big')")
  const labels = types.labels(toField(size).typeOid)?.join(", ") ?? "none"
  console.log(`size: enum(${labels}), before the catalog: ${before}`)
}

function printTyped(): void {
  const types = mariadbTypes()
  const typed: [type: string, input: string][] = [
    ["int", "007"],
    ["int", "abc"],
    ["tinyint(1)", "YES"],
    ["float", "1e39"],
    ["set('a','b','c')", "c, a"],
    ["datetime", "2026-1-2 3:04"],
  ]
  for (const [type, input] of typed) {
    let outcome = ""
    try {
      outcome = `is ${types.codec(typeNumberOf(type) ?? 0).encode(input)}`
    } catch (error) {
      outcome = String(error)
    }
    console.log(`${type} ${JSON.stringify(input)} ${outcome}`)
  }
  const names = [
    column("a", 246, { length: 12, decimals: 2 }),
    column("a", 253, { length: 80, charset: 45 }),
    column("a", 252, { length: 67108860, charset: 45 }),
    column("a", 8, { length: 20, flags: 0x20 }),
  ]
  console.log(names.map((packet) => types.nameOf(toField(packet))).join(", "))
}

function written(parts: readonly Part[]): string {
  const { sql, params } = render(parts, mysqlDialect)
  return `${sql} [${params.map((value: Value) => String(value)).join(", ")}]`
}

function printStatements(): void {
  const values: [type: string, value: string][] = [
    ["float", "0.1"],
    ["blob", "\\x00ff"],
    ["json", "[1]"],
    ["bit(3)", "101"],
  ]
  for (const [type, value] of values) {
    const number = typeNumberOf(type) ?? 0
    const statements = [
      assignedParts("c", value, number),
      sameKeyParts("c", "c", value, number),
      sameValueParts("c", "c", value, number),
    ]
    console.log(`${type}: ${statements.map(written).join(", ")}`)
  }
  const sql = "SELECT 1 FROM orders o WHERE o.id = ? AND 1 + id = ? AND name IN ('?', ?)"
  const found = readComparedColumns(sql, mariadbDialect)
  const columns = (found?.columns ?? []).map((name) => name ?? "none")
  console.log(`compared in ${found?.tables}: ${columns.join(", ")}`)
}

/** Prints what is read, typed and written. */
export function run(): void {
  printReads()
  printTyped()
  printStatements()
}
