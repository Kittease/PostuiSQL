import assert from "node:assert/strict"
import { test } from "node:test"
import { mysqlServer } from "../../../scripts/mysql.ts"
import { createDatabaseOn } from "../../helpers/db.ts"
import { checkSeed } from "./seed-checks.ts"

checkSeed(mysqlServer)

test("the seed has what only MySQL has, and nothing of MariaDB", () => {
  const db = createDatabaseOn(mysqlServer)
  assert.equal(
    db.run(`SELECT expression FROM information_schema.statistics
            WHERE table_schema = database() AND index_name = 'customers_lower_name_idx'`),
    "lower(`name`)",
  )
  assert.equal(db.run("SHOW TABLES LIKE 'mariadb%'"), "")
})
