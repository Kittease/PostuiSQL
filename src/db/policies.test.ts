import assert from "node:assert/strict"
import { test } from "node:test"
import type { Policy } from "../core/catalog.ts"
import {
  describeRowSecurity,
  hasRowSecurity,
  policyConditions,
  policyStatement,
} from "./policies.ts"

const own: Policy = {
  name: "own",
  permissive: true,
  roles: ["public"],
  command: "ALL",
  using: "(owner = CURRENT_USER)",
  check: null,
}

test("there is something to say once it is enabled, or as soon as there is a policy", () => {
  assert.equal(hasRowSecurity({ enabled: false, forced: false, policies: [] }), false)
  assert.equal(hasRowSecurity({ enabled: false, forced: true, policies: [] }), false)
  assert.equal(hasRowSecurity({ enabled: true, forced: false, policies: [] }), true)
  assert.equal(hasRowSecurity({ enabled: false, forced: false, policies: [own] }), true)
})

test("the state tells whether the owner is concerned, and when the policies do nothing", () => {
  const describe = (enabled: boolean, forced: boolean) =>
    describeRowSecurity({ enabled, forced, policies: [own] })
  assert.equal(describe(true, false), "enabled, except for the owner")
  assert.equal(describe(true, true), "enabled, forced on the owner too")
  assert.equal(describe(false, false), "disabled: the policies are not applied")
  assert.equal(describe(false, true), "disabled: the policies are not applied")
})

test("the statement has every part of a policy, and quotes the names that need it", () => {
  const relation = { schema: "public", name: "Odd Names" }
  assert.equal(
    policyStatement(relation, own),
    'CREATE POLICY own ON public."Odd Names"\n  AS PERMISSIVE\n  FOR ALL\n  TO public\n  USING ((owner = CURRENT_USER));',
  )
  const other: Policy = {
    name: "Only mine",
    permissive: false,
    roles: ["App", "readonly"],
    command: "UPDATE",
    using: "true",
    check: "(a > 0)",
  }
  assert.equal(
    policyStatement(relation, other),
    'CREATE POLICY "Only mine" ON public."Odd Names"\n  AS RESTRICTIVE\n  FOR UPDATE\n  TO "App", readonly\n  USING (true)\n  WITH CHECK ((a > 0));',
  )
})

test("the conditions are on one line, and a policy can have none", () => {
  const using = "(EXISTS ( SELECT 1\n   FROM teams\n  WHERE (teams.id = t.team)))"
  const policy: Policy = {
    name: "team",
    permissive: true,
    roles: ["public"],
    command: "ALL",
    using,
    check: "true",
  }
  assert.equal(
    policyConditions(policy),
    "USING ((EXISTS ( SELECT 1 FROM teams WHERE (teams.id = t.team)))) WITH CHECK (true)",
  )
  const empty: Policy = {
    name: "none",
    permissive: true,
    roles: ["public"],
    command: "INSERT",
    using: null,
    check: null,
  }
  assert.equal(policyConditions(empty), "")
})
