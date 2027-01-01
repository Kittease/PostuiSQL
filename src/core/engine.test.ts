import assert from "node:assert/strict"
import { test } from "node:test"
import { defaultEngineId, type Engine, findEngine } from "./engine.ts"
import { RefusedError } from "./errors.ts"
import { inventedAdmin, inventedDialect, inventedProfile } from "./fakes/index.ts"

function engine(id: string): Engine {
  return {
    id,
    name: id.toUpperCase(),
    capabilities: {
      schemas: false,
      databases: false,
      readOnly: false,
      explain: "plan",
      enforcesSizes: true,
    },
    profile: inventedProfile,
    types: () => assert.fail("The types are not asked for."),
    dialect: inventedDialect,
    describeServer: ({ version }) => `${id} ${version}`,
    rowSecurity: null,
    buildChanges: () => assert.fail("No change is written."),
    buildComparison: () => assert.fail("No row is compared."),
    readPlan: () => assert.fail("No plan is asked for."),
    admin: inventedAdmin,
    structure: null,
  }
}

const first = [engine("alpha"), engine("postgresql"), engine("zeta")]

test("an engine is found by its id, whatever the order of the list", () => {
  for (const engines of [first, first.toReversed()]) {
    assert.equal(findEngine(engines, defaultEngineId).name, "POSTGRESQL")
    assert.equal(findEngine(engines, "alpha").name, "ALPHA")
  }
})

test("an unknown id is an error that names it, and never another engine", () => {
  for (const id of ["oracle", "", "PostgreSQL"]) {
    assert.throws(
      () => findEngine(first.toReversed(), id),
      new RefusedError(
        `PostuiSQL does not know the engine "${id}". Use one of these: alpha, postgresql, zeta.`,
      ),
    )
  }
  assert.throws(() => findEngine(first, "a\u001b[2J"), /the engine "a\\x1b\[2J"/)
})
