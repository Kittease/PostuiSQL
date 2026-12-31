// What `src/db` takes from the engine or the dialect it is given.
import assert from "node:assert/strict"
import { test } from "node:test"
import {
  computedField,
  createFakeServices,
  fakeColumn,
  fakeTable,
  inventedDialect,
  sampleProfiles,
} from "../core/fakes/index.ts"
import {
  type Change,
  type Engine,
  findByName,
  type Profile,
  type TypeDefinition,
} from "../core/index.ts"
import { createTypeRegistry } from "../engines/postgresql/types.ts"
import { applyChanges } from "./apply.ts"
import { render, separate } from "./change-parts.ts"
import { buildChangeSet } from "./changeset.ts"
import { type Link, linkedRowsSql, wholeTableSql } from "./linked-rows.ts"
import { referencedRowsSql } from "./referenced-rows.ts"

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

/** Its codecs are those of PostgreSQL, for numbers of its own: 7 is an integer. */
function inventedTypes(definitions: readonly TypeDefinition[]) {
  const types = createTypeRegistry(definitions)
  return { ...types, codec: (oid: number) => types.codec(oid === 7 ? 23 : oid) }
}

const invented: Engine = {
  id: "invented",
  name: "InventedDB",
  capabilities: { schemas: true, databases: false, readOnly: true, explain: "plan" },
  types: inventedTypes,
  dialect: inventedDialect,
  describeServer: ({ version }) => `InventedDB ${version}`,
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
