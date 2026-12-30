// Not run natively: scriptc compiles deepEqual only for two values of the same type.
// Compares the codecs with the server: its catalog, the text it writes and the text it reads.
import assert from "node:assert/strict"
import { test } from "node:test"
import { createTestDatabase } from "../../../test/helpers/db.ts"
import { quoteIdentifier, quoteLiteral } from "../../core/quote.ts"
import { createTypeRegistry } from "./index.ts"

const db = createTestDatabase()
const registry = createTypeRegistry()

/** Runs a query whose rows are one JSON value each, so that any text survives psql. */
function rows<T>(sql: string): T[] {
  return db
    .psql(sql)
    .split("\n")
    .filter((line) => line !== "")
    .map((line): T => JSON.parse(line))
}

interface CatalogType {
  oid: number
  name: string
  arrayOid: number
  delimiter: string
}

test("the built-in types have the OIDs, names and delimiters of the catalog", () => {
  const types = rows<CatalogType>(`
    SELECT json_build_object('oid', oid::int, 'name', format_type(oid, NULL),
      'arrayOid', typarray::int, 'delimiter', typdelim)
    FROM pg_type WHERE typnamespace = 'pg_catalog'::regnamespace AND typarray <> 0`)
  const shortNames: Record<string, string> = {
    character: "char",
    "character varying": "varchar",
    "time without time zone": "time",
    "time with time zone": "timetz",
    "timestamp without time zone": "timestamp",
    "timestamp with time zone": "timestamptz",
  }
  const known = types.filter(({ oid }) => registry.codec(oid).kind !== "unknown")
  assert.equal(known.length, 49)
  for (const { oid, name, arrayOid, delimiter } of known) {
    const typeName = shortNames[name] ?? name
    assert.equal(registry.codec(oid).typeName, typeName)
    const array = registry.codec(arrayOid)
    assert.equal(array.typeName, `${typeName}[]`)
    assert.deepEqual(array.decode(`{NULL${delimiter}NULL}`), {
      kind: "array",
      bounds: "",
      elements: [null, null],
    })
  }
})

test("every sample of the seed is read, and written back unchanged", () => {
  const types = createTypeRegistry()
  for (const { oid, name, arrayOid, labels } of rows<CatalogType & { labels: string[] }>(`
    SELECT json_build_object('oid', t.oid::int, 'name', typname, 'arrayOid', typarray::int,
      'labels', (SELECT json_agg(enumlabel ORDER BY enumsortorder) FROM pg_enum WHERE enumtypid = t.oid))
    FROM pg_type t WHERE typtype = 'e' AND typnamespace = 'public'::regnamespace`)) {
    types.define({ kind: "enum", oid, name, arrayOid, labels })
  }
  for (const { oid, name, arrayOid, baseOid } of rows<CatalogType & { baseOid: number }>(`
    SELECT json_build_object('oid', oid::int, 'name', typname, 'arrayOid', typarray::int,
      'baseOid', typbasetype::int)
    FROM pg_type WHERE typtype = 'd' AND typnamespace = 'public'::regnamespace`)) {
    types.define({ kind: "domain", oid, name, arrayOid, baseOid })
  }
  const columns = rows<{ name: string; oid: number }>(`
    SELECT json_build_object('name', attname, 'oid', atttypid::int)
    FROM pg_attribute WHERE attrelid = 'public.type_samples'::regclass AND attnum > 0
    ORDER BY attnum`)
  assert.equal(columns.length, 26)
  for (const { name, oid } of columns) {
    const codec = types.codec(oid)
    assert.notEqual(codec.kind, "unknown", name)
    const column = quoteIdentifier(name)
    // Unlike a cast to text, format() writes a boolean as the server sends it.
    const values = rows<string>(`
      SELECT to_json(format('%s', ${column})) FROM public.type_samples WHERE ${column} IS NOT NULL`)
    assert.ok(values.length > 0)
    for (const value of values) {
      assert.equal(codec.decode(value).kind, codec.kind, `${name}: ${value}`)
      assert.equal(codec.encode(value), value, name)
    }
  }
})

/** Types with inputs that the codec rewrites, or checks with its own grammar. */
const typed: [oid: number, type: string, ...inputs: string[]][] = [
  [16, "boolean", "true", "Y", "of", "tr", "0"],
  [20, "bigint", "+007", "-0", "-9223372036854775808"],
  [1700, "numeric", "+007.50", ".5", "5.", "-0.00", "1E3", "nan", "-inf", "1.5e-3"],
  [700, "real", ".5", "-0", "3.4028235e38", "1e-45", "inf"],
  [701, "double precision", "5.", "1.7976931348623157e308", "5e-324", "0e999"],
  [
    1082,
    "date",
    "2026-1-5",
    "0044-3-15 bc",
    "0001-02-29 BC",
    "0099-01-01",
    "2026-01-05 AD",
    "epoch",
  ],
  [1083, "time", "9:30", "13:45:30.500", "24:00", "23:59:60", "13:45:30.", "allballs"],
  [1114, "timestamp", "2026-12-30", "2026-12-30T9:05", "2026-12-30 24:00", "0044-3-15 10:00 BC"],
  [1184, "timestamptz", "2026-12-30T13:45:30Z", "2026-12-30 13:45+0530", "2026-12-30 13:45 +1"],
  [
    1184,
    "timestamptz",
    "2026-07-30 13:45 Europe/Paris",
    "2026-12-30 13:45",
    "2026-12-30 13:45-3:30",
  ],
  [1184, "timestamptz", "2026-12-30 1:45 PM", "0044-3-15 10:00 UTC BC", "2026-12-30 13:45 EST5EDT"],
  [1186, "interval", "2 hours 30 min", "1.5 days", "2h", "90", "1 04:05", "1-2", "@ 1 day ago"],
  [1186, "interval", "P1Y2M3DT4H5M6.5S", ".5 weeks", "-0.5 weeks", "1 day 5", "P1W", "PT1H", "0"],
  [
    1186,
    "interval",
    "1 millennium 2 centuries 3 decs 4 msecs 5 us",
    "-1-2 +3 -4:05:06.7",
    "infinity",
  ],
  [2950, "uuid", "{A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11}", "a0eebc999c0b4ef8bb6d6bb9bd380a11"],
  [17, "bytea", "\\xDE AD", ""],
  [1007, "integer[]", " { 1 , null , +3 } ", "[0:1] = {1,2}", "{{1,2},{3,4}}", "{}", " { } "],
  [1009, "text[]", '{ a b , "c" }', "{a\\,b,\\NULL,x\\ }", '{"a\\"b\\\\", "\\n"}', "{a\vb,\u00a0}"],
]

test("the server reads the rewritten text as it reads what was typed", () => {
  const cases = typed.flatMap(([oid, type, ...inputs]) => {
    const codec = registry.codec(oid)
    return inputs.map((input) => ({ type, input, encoded: codec.encode(input) }))
  })
  const results = rows<[string, string]>(
    cases
      .map(({ type, input, encoded }) => {
        const texts = [input, encoded].map((text) => `(${quoteLiteral(text)}::${type})::text`)
        return `SELECT json_build_array(${texts.join(", ")});`
      })
      .join("\n"),
  )
  assert.equal(results.length, cases.length)
  for (const [index, [fromInput, fromEncoded]] of results.entries()) {
    assert.equal(fromEncoded, fromInput, JSON.stringify(cases[index]))
  }
})

test("every interval unit that is accepted exists", () => {
  const units = `microsecond microseconds us usec usecs usecond useconds millisecond milliseconds ms
    msec msecs msecond mseconds second seconds s sec secs minute minutes m min mins hour hours h hr
    hrs day days d week weeks w month months mon mons year years y yr yrs decade decades dec decs
    century centuries c cent millennium millennia mil mils`.split(/\s+/)
  const intervals = units.map((unit) => registry.codec(1186).encode(`2 ${unit}`))
  db.psql(intervals.map((text) => `SELECT interval ${quoteLiteral(text)};`).join("\n"))
})
