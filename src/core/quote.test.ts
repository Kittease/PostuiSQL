import assert from "node:assert/strict"
import { test } from "node:test"
import { quoteIdentifier, quoteLiteral } from "./quote.ts"

test("a plain name stays bare", () => {
  for (const name of ["orders", "order_items", "_private", "line2", "name", "status"]) {
    assert.equal(quoteIdentifier(name), name)
  }
})

test("a name that PostgreSQL would misread is quoted", () => {
  const cases = {
    order: '"order"',
    user: '"user"',
    Orders: '"Orders"',
    "unit price": '"unit price"',
    "2fa": '"2fa"',
    été: '"été"',
    'say "hi"': '"say ""hi"""',
    "a;drop": '"a;drop"',
  }
  for (const [name, expected] of Object.entries(cases)) {
    assert.equal(quoteIdentifier(name), expected)
  }
})

test("a literal doubles its quotes", () => {
  assert.equal(quoteLiteral(""), "''")
  assert.equal(quoteLiteral("L'été"), "'L''été'")
  assert.equal(quoteLiteral("two\nlines"), "'two\nlines'")
})

test("a literal with a backslash does not depend on standard_conforming_strings", () => {
  assert.equal(quoteLiteral("C:\\it's"), "E'C:\\\\it''s'")
})
