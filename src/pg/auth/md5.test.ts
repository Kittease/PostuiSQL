import assert from "node:assert/strict"
import { test } from "node:test"
import { md5Password } from "./md5.ts"

test("an MD5 answer is the one PostgreSQL computes", () => {
  // PostgreSQL 18, after creating the role with password_encryption = 'md5':
  //   SELECT 'md5' || md5(substr(rolpassword, 4)::bytea || '\x01ff0080'::bytea)
  //   FROM pg_authid WHERE rolname = 'zoé'
  assert.equal(
    md5Password("zoé", "s3crét ☃", Buffer.from([0x01, 0xff, 0x00, 0x80])),
    "md5fbc335dfe36f4390c423b5357811845f",
  )
})
