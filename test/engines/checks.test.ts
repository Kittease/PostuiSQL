// The common checks on engines that cannot do everything: each capability that is off has to be
// refused. PostgreSQL has them all, so its own run never goes there.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createFakeServices } from "../../src/core/fakes/index.ts"
import type { Capabilities, Engine, EngineDriver, ReadPlan } from "../../src/core/index.ts"
import { RefusedError } from "../../src/core/index.ts"
import { defaultEngine } from "../../src/engines/index.ts"
import { checkDatabases, checkExplain, checkReadOnly, type EngineUnderTest } from "./checks.ts"

/** Its `notes` never change. */
const database = {
  name: "shop",
  url: "postgres://ada@localhost/shop",
  run: () => "1|one|1\n2|two|2\n3||3",
}

/** An engine in memory with these capabilities, whose parts can be replaced. */
function subject(
  capabilities: Partial<Capabilities>,
  parts: Partial<EngineDriver> = {},
  readPlan: Engine["readPlan"] = defaultEngine().readPlan,
): EngineUnderTest {
  const engine = defaultEngine()
  const { connections, catalog, data } = createFakeServices()
  const findPassword = () => Promise.resolve(null)
  return {
    engine: { ...engine, capabilities: { ...engine.capabilities, ...capabilities }, readPlan },
    driver: { id: engine.id, connections, catalog, data, findPassword, ...parts },
    database,
    schema: "public",
    events: { schema: "audit", name: "events" },
    slow: "",
    writes: [],
  }
}

function refuse(): Promise<never> {
  return Promise.reject(new RefusedError("This engine cannot do it."))
}

describe("an engine that cannot refuse every write", () => {
  test("passes when it opens no read-only connection", () =>
    checkReadOnly(subject({ readOnly: false }, { connections: { connect: refuse } })))

  test("fails when it opens one all the same", () =>
    assert.rejects(checkReadOnly(subject({ readOnly: false })), /It did not fail/))
})

describe("an engine that goes to no other database", () => {
  test("passes when it refuses to name them", () => {
    const { catalog } = createFakeServices()
    const refusing = {
      databases: refuse,
      snapshot: catalog.snapshot.bind(catalog),
      refresh: catalog.refresh.bind(catalog),
      detail: catalog.detail.bind(catalog),
      ddl: catalog.ddl.bind(catalog),
    }
    return checkDatabases(subject({ databases: false }, { catalog: refusing }))
  })

  test("fails when it names some", () =>
    assert.rejects(checkDatabases(subject({ databases: false })), /It did not fail/))
})

describe("an engine that cannot measure every statement", () => {
  /** Measures the statements that `measures` accepts, and refuses the others. */
  const reading =
    (measures: (sql: string) => boolean): Engine["readPlan"] =>
    async (_connection, sql, { analyze }): Promise<ReadPlan> => {
      if (analyze && !measures(sql)) {
        return refuse()
      }
      const root = {
        ...{ id: 0, label: "SCAN notes", type: "SCAN", relation: "notes", alias: null },
        ...{ index: null, subplan: null, startupCost: null, totalCost: null, estimatedRows: null },
        ...{ actualRows: null, loops: null, inclusiveMs: null, exclusiveMs: null, slowest: false },
        ...{ misestimate: null, details: [], children: [] },
      }
      return {
        text: "SCAN notes",
        plans: [{ root, planningMs: null, executionMs: null, details: [] }],
      }
    }
  const isRead = (sql: string) => sql.startsWith("SELECT")

  test("passes when it refuses the others", async () => {
    await checkExplain(
      subject(
        { explain: "plan" },
        {},
        reading(() => false),
      ),
    )
    await checkExplain(subject({ explain: "measure-reads" }, {}, reading(isRead)))
    await checkExplain(
      subject(
        { explain: "measure" },
        {},
        reading(() => true),
      ),
    )
  })

  test("fails when it measures one that it should not", async () => {
    const plan = checkExplain(subject({ explain: "plan" }, {}, reading(isRead)))
    await assert.rejects(plan, /It did not fail/)
    const reads = checkExplain(
      subject(
        { explain: "measure-reads" },
        {},
        reading(() => true),
      ),
    )
    await assert.rejects(reads, /It did not fail/)
  })
})
