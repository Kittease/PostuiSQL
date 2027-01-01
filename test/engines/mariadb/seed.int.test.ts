import assert from "node:assert/strict"
import { test } from "node:test"
import { mariadbServer } from "../../../scripts/mysql.ts"
import { createDatabaseOn } from "../../helpers/db.ts"
import { checkSeed } from "../mysql/seed-checks.ts"

checkSeed(mariadbServer)

test("the seed has what only MariaDB has, and nothing of MySQL", () => {
  const db = createDatabaseOn(mariadbServer)
  assert.equal(db.run("SELECT nextval(invoice_numbers)"), "1000")
  assert.equal(
    db.run("SELECT * FROM mariadb_samples WHERE id = 1"),
    "1|a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11|192.168.0.1|2001:db8::1",
  )
  assert.equal(db.run("SHOW INDEX FROM customers WHERE Key_name LIKE '%lower%'"), "")
})
