// Checks that the fixture of the interface tests is what the server sends for the seed.
import assert from "node:assert/strict"
import { test } from "node:test"
import { createTypeRegistry } from "../src/pg/types/index.ts"
import { typeSampleKinds, typeSampleRows, typeSampleSql } from "./fixtures/type-samples.ts"
import { connectionsTo } from "./helpers/connection.ts"
import { createTestDatabase } from "./helpers/db.ts"

const db = createTestDatabase()
const { targetWith, withConnection } = connectionsTo(db)

test("the samples are those of the seed, with the kinds of their codecs", async () => {
  await withConnection(targetWith(), async (connection) => {
    const { fields, rows } = await connection.execute(typeSampleSql, [])
    const types = createTypeRegistry(connection.types)
    assert.deepEqual(
      fields.map(({ name, typeOid }) => [name, types.codec(typeOid).kind]),
      typeSampleKinds,
    )
    assert.deepEqual(rows, typeSampleRows)

    // A result has the base type of a domain, not the domain.
    const seed = await connection.execute(
      `SELECT DISTINCT coalesce(nullif(typbasetype, 0), pg_type.oid)
       FROM pg_attribute JOIN pg_class ON pg_class.oid = attrelid
         JOIN pg_type ON pg_type.oid = atttypid
       WHERE relnamespace IN ('public'::regnamespace, 'audit'::regnamespace)
         AND relkind IN ('r', 'v', 'm') AND attnum > 0 AND NOT attisdropped`,
      [],
    )
    const sampled = fields.map(({ typeOid }) => String(typeOid))
    const missing = seed.rows.flat().filter((oid) => !sampled.includes(oid ?? ""))
    assert.deepEqual(missing, [], "The samples lack a type that the seed uses.")
  })
})
