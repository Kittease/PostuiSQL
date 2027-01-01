// What `src/db` takes from the engine or the dialect it is given.
import assert from "node:assert/strict"
import { test } from "node:test"
import {
  computedField,
  createFakeServices,
  fakeColumn,
  fakeTable,
  inventedAdmin,
  inventedDialect,
  inventedProfile,
  sampleProfiles,
} from "../core/fakes/index.ts"
import {
  type Change,
  type Engine,
  findByName,
  PgError,
  type Profile,
  ServerError,
  type ServerProblem,
  type TypeDefinition,
  type TypeRegistry,
} from "../core/index.ts"
import { createTypeRegistry } from "../engines/postgresql/types.ts"
import { applyChanges } from "./apply.ts"
import { render, separate } from "./change-parts.ts"
import { buildChangeSet } from "./changeset.ts"
import { type ImportRules, importRows } from "./import.ts"
import { cellChecks } from "./import-check.ts"
import { type Link, linkedRowsSql, wholeTableSql } from "./linked-rows.ts"
import { referencedRowsSql, referenceOf } from "./referenced-rows.ts"

const relation = { schema: "shop", name: "customers" }

test("the rows that a link leads to are read in the dialect", () => {
  const link: Link = {
    relation,
    columns: ["customer_id"],
    pairs: [{ column: "id", from: "customer_id", field: 0, typeOid: 23 }],
    problem: null,
  }
  assert.equal(wholeTableSql(relation, inventedDialect), "SELECT * FROM `shop`.`customers`")
  assert.match(linkedRowsSql(link, ["42"], inventedDialect), /\nWHERE `id` = "42"$/)
})

test("the rows that a foreign key can point to are looked for in the dialect", () => {
  assert.equal(
    referencedRowsSql({ relation, key: "id", label: "name" }, inventedDialect),
    [
      "SELECT CAST(r.`id` AS CHAR), LEFT(CAST(r.`name` AS CHAR), 200)",
      "FROM `shop`.`customers` AS r",
      "WHERE UPPER(r.`id`) LIKE UPPER(?) OR UPPER(r.`name`) LIKE UPPER(?)",
      "ORDER BY r.`id`",
      "LIMIT 50",
    ].join("\n"),
  )
})

test("the column that names a referenced row is the one that the types of the engine choose", () => {
  const shop = createFakeServices().shop.snapshot()
  const columns = shop.relations.find(({ name }) => name === "customers")?.columns ?? []
  const last = columns.at(-1)?.name
  const orders = { schema: "public", name: "orders" }
  const types = createTypeRegistry()
  const labelWith = (textUse: TypeRegistry["textUse"]) =>
    referenceOf(orders, "customer_id", shop, { ...types, textUse })?.label
  assert.equal(
    labelWith(({ name }) => (name === last ? "plain" : "special")),
    last,
  )
  assert.equal(
    labelWith(({ name }) => (name === last ? "special" : null)),
    last,
  )
  assert.equal(
    labelWith(() => null),
    null,
  )
})

/** Its codecs are those of PostgreSQL, for numbers of its own: 7 is an integer. */
function inventedTypes(definitions: readonly TypeDefinition[]) {
  const types = createTypeRegistry(definitions)
  return { ...types, codec: (oid: number) => types.codec(oid === 7 ? 23 : oid) }
}

const invented: Engine = {
  id: "invented",
  name: "InventedDB",
  capabilities: {
    schemas: true,
    databases: false,
    readOnly: true,
    explain: "plan",
    enforcesSizes: true,
  },
  profile: inventedProfile,
  types: inventedTypes,
  dialect: inventedDialect,
  describeServer: ({ version }) => `InventedDB ${version}`,
  rowSecurity: null,
  buildChanges: (changes, catalog) =>
    buildChangeSet(changes, catalog, inventedDialect, ({ key, original }, typeOf) => {
      const parts = [...key, ...original].map(({ column, value }) => [
        `${column} SAME `,
        { column, value, typeOid: typeOf(column) },
      ])
      return render(["ERASE ", ...separate(parts, " & ")], inventedDialect)
    }),
  buildComparison: ({ original }) => ({
    sql: "COMPARE ?",
    params: original.map((one) => one.value),
  }),
  readPlan: () => assert.fail("No plan is asked for."),
  admin: inventedAdmin,
  structure: null,
}

const { relation: customers } = fakeTable({
  oid: 20_000,
  schema: "shop",
  name: "customers",
  columns: [fakeColumn("id", "bigint", { identity: "always" }), fakeColumn("name", "text")],
  primaryKey: ["id"],
  rows: [],
})
const catalog = { relations: [customers], foreignKeys: [] }

const removal: Change = {
  kind: "delete",
  id: "a",
  relation,
  key: [{ column: "id", value: "1" }],
  original: [{ column: "name", value: "Ada" }],
}

async function connect() {
  const services = createFakeServices()
  const profile = findByName(sampleProfiles, "shop-local") as Profile
  const connection = await services.connections.connect(profile, null)
  return { connection, shop: services.shop, sent: () => services.connections.current?.statements }
}

test("the statements of the queue are written by the engine, in its dialect", () => {
  const { statements } = invented.buildChanges([removal], catalog)
  assert.deepEqual(
    statements.map(({ sql, params, display }) => ({ sql, params, display })),
    [
      {
        sql: "ERASE id SAME ? & name SAME ?",
        params: ["1", "Ada"],
        display: 'ERASE id SAME "1" & name SAME "Ada"',
      },
    ],
  )
  const lost: Change = { kind: "delete", id: "b", relation, key: [], original: [] }
  assert.throws(() => invented.buildChanges([lost], catalog), {
    name: "RefusedError",
    message: /^A change to `shop`\.`customers` has no primary key/,
  })
})

test("a conflict is found with the comparison of the engine, and told in its dialect", async () => {
  const { connection, shop, sent } = await connect()
  shop.respond("ERASE id SAME ? & name SAME ?", { command: "DELETE 0" })
  shop.respond("COMPARE ?", { fields: [computedField("same", 16)], rows: [["f"]] })
  const result = await applyChanges(connection, [removal], catalog, invented)
  assert.ok(!result.ok)
  assert.equal(result.problem, "conflict")
  assert.match(result.message, /^The row of `shop`\.`customers` with id 1 changed .* \(name\)\./)
  assert.ok(sent()?.includes("COMPARE ?"))
})

/** An error of a server that has codes of its own. */
class InventedError extends ServerError {
  override get problem(): ServerProblem {
    return this.code === "TAKEN" ? "constraint" : "other"
  }
}

test("an error of the server stops the queue whatever its engine, with its column", async () => {
  const { connection, shop } = await connect()
  const error = new InventedError({
    code: "TAKEN",
    message: "The name is taken",
    detail: null,
    hint: null,
    position: null,
    where: null,
    schema: "shop",
    table: "customers",
    column: "name",
    constraint: "one_name",
  })
  // The fakes are of PostgreSQL, and only throw what they are given.
  shop.failOn("ERASE", error as unknown as PgError)
  const result = await applyChanges(connection, [removal], catalog, invented)
  assert.ok(!result.ok)
  assert.deepEqual(
    [result.problem, result.changeId, result.message, result.column, result.error?.constraint],
    ["constraint", "a", "The name is taken", "name", "one_name"],
  )
})

/** Two parameters at most, and errors that name a value as `value 2`. */
const rules: ImportRules = {
  maxParameters: 2,
  isAboutRows: ({ code }) => code === "ROW",
  parameterOf: ({ message }) => Number(/value (\d+)/.exec(message)?.[1] ?? 0),
  columnsOf: () => null,
  sentenceOf: ({ message }) => `The server said: ${message}`,
}
const insertion = "INSERT INTO `shop`.`customers` (`id`, `name`) FORCING IDS\nVALUES (?, ?)"

test("an import is written in the dialect, in the size that the server takes", async () => {
  const { connection, shop, sent } = await connect()
  shop.respond(insertion, { command: "INSERT 0 1" })
  const rows = [
    ["1", "Ada"],
    ["2", "Bob"],
  ]
  const rowImport = { relation: customers, columns: customers.columns, rows }
  const result = await importRows(connection, rowImport, invented, rules)
  assert.deepEqual(result, { ok: true, count: 2 })
  assert.equal(sent()?.filter((sql) => sql === insertion).length, 2)
})

test("the error of an import is read by the rules of the engine", async () => {
  const { connection, shop } = await connect()
  const message = "value 2 is odd"
  shop.failOn("FORCING IDS", new PgError({ severity: "ERROR", code: "ROW", message }))
  const rowImport = { relation: customers, columns: customers.columns, rows: [["1", "Ada"]] }
  assert.deepEqual(await importRows(connection, rowImport, invented, rules), {
    ok: false,
    firstRow: 1,
    lastRow: 1,
    column: "name",
    message: "The server said: value 2 is odd",
  })
})

test("the values of an import are checked with the types of the engine", () => {
  const column = { ...fakeColumn("size", "integer"), number: 1, typeOid: 7 }
  const [check] = cellChecks([column], [], invented)
  assert.equal(check?.("12"), null)
  assert.match(check?.("many") ?? "", /^"many" is not a valid integer\./)
})
