// From a change of structure to the plan that the driver receives, with an engine that writes plans.
import assert from "node:assert/strict"
import { after, describe, test } from "node:test"
import { openUiTest, shownTheme, type UiTest } from "../../../test/helpers/ui.ts"
import { createFakeServices, type FakeServices } from "../../core/fakes/index.ts"
import {
  ConnectionError,
  cancelledError,
  type Engine,
  PgError,
  RefusedError,
  type RelationRef,
  type StructureChange,
  type StructurePlan,
  type TableParts,
} from "../../core/index.ts"
import { engines } from "../../engines/index.ts"
import { openSample } from "../demo.ts"
import { disconnect } from "../session.ts"
import { openChangeForm, startChange } from "./start.ts"
import { type GoBack, openStructureReview } from "./structure-review.ts"
import { engineWith, type PlanOf, samplePlan, sampleRules } from "./testing.ts"

// Update the snapshots with:
// node --test --test-update-snapshots src/ui/structure-changes/structure-review.test.ts
const asText = { serializers: [(value: string) => value] }

const sizes = [
  [80, 24],
  [160, 50],
] as const

const orders: RelationRef = { schema: "public", name: "orders" }

/** What the engine gives for the next changes. */
let planOf: PlanOf
/** What it was asked for. */
const asked: { change: StructureChange; table: TableParts | null }[] = []

const withForms = engineWith(
  sampleRules((change, table, signal) => {
    asked.push({ change, table })
    return planOf(change, table, signal)
  }),
)
const withoutForms = engineWith(null)
// The registry is the only way for the app to find an engine. Each test file has its own process.
const registry = engines as Engine[]
registry.push(withForms, withoutForms)
after(() => {
  registry.length -= 2
})

const typeChange: StructureChange = {
  kind: "change-column",
  relation: orders,
  column: "currency",
  to: { name: null, type: "text", convertWith: null, nullable: null, defaultValue: null },
}

const drop: StructureChange = { kind: "drop-column", relation: orders, column: "currency" }

const alter =
  "ALTER TABLE public.orders\n  ALTER COLUMN currency TYPE text,\n  ALTER COLUMN currency SET DEFAULT 'EUR'"

const warning = "Nobody can read or write public.orders while its rows are converted."
const loss = "The column currency is dropped, with its value in about 64 rows."

interface OpenOptions {
  readonly columns?: number
  readonly rows?: number
  readonly engine?: Engine
  readonly services?: FakeServices
}

/** The rows of `public.orders`, on a server of an engine that has forms. */
async function open(options: OpenOptions = {}): Promise<UiTest> {
  const { columns, rows, engine = withForms, services = createFakeServices() } = options
  planOf = () => Promise.resolve(samplePlan([alter], { warnings: [warning] }))
  asked.length = 0
  const { profiles } = services.config
  profiles.items = profiles.items.map((profile) => ({ ...profile, engine: engine.id }))
  const ui = openUiTest({ columns, rows, services })
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  return ui
}

async function go(ui: UiTest, ...keys: string[]): Promise<void> {
  ui.press(...keys)
  await ui.settle()
}

/** Opens the review of a change, as a key that drops something does. */
async function review(
  ui: UiTest,
  change: StructureChange = typeChange,
  back: GoBack | null = null,
): Promise<void> {
  startChange(ui.app, change.relation, (base) => openStructureReview(ui.app, base, change, back))
  await ui.settle()
}

const stateOf = (ui: UiTest) => ui.app.state
const messages = (ui: UiTest) => stateOf(ui).notifications.map(({ message }) => message)
const plansOf = (ui: UiTest) => ui.services.data.structurePlans

/** All that a plan sends, as the review writes it. */
function sentBy({ before, statements, after: last, transaction }: StructurePlan): string {
  const inside = statements.map(({ sql }) => sql)
  const sent = transaction ? ["BEGIN", ...inside, "COMMIT"] : inside
  return [...before, ...sent, ...last].map((sql) => `${sql};`).join("\n\n")
}

/** The rows of the box, without its border. */
function boxOf(ui: UiTest): string[] {
  const lines = ui.screen().split("\n")
  const top = lines.findIndex((line) =>
    /─ (Change|Drop|Create|Rename) \S+( [^ ─]\S*)* ─/.test(line),
  )
  assert.ok(top >= 0, `No review in:\n${ui.screen()}`)
  const left = lines[top]?.lastIndexOf("╭─ ") ?? 0
  const right = lines[top]?.indexOf("╮", left) ?? 0
  const end = lines.findIndex((line, index) => index > top && line[left] === "╰")
  return lines.slice(top + 1, end).map((line) => line.slice(left + 2, right - 1).trimEnd())
}

/** What is between the sentences and the end of the box: the SQL. */
function shownSql(ui: UiTest): string[] {
  const lines = boxOf(ui)
  return lines.slice(lines.indexOf("") + 1)
}

/** Resolves once the driver was called: it is then waiting for the fake. */
const reachDriver = () => new Promise<void>((resolve) => setImmediate(resolve))

for (const [columns, rows] of sizes) {
  describe(`at ${columns}x${rows}`, () => {
    test("the review shows what is sent, and sends nothing", async (t) => {
      const ui = await open({ columns, rows })
      await review(ui)
      t.assert.snapshot(ui.screen(), asText)
      assert.deepEqual(plansOf(ui), [])
    })

    test("what the driver receives is what was on the screen", async () => {
      const ui = await open({ columns, rows })
      await review(ui)
      const shown = shownSql(ui).map((line) => line.replace(/^ {2}/, ""))
      await go(ui, "enter")
      const [plan, ...others] = plansOf(ui)
      assert.ok(plan)
      assert.deepEqual(others, [])
      assert.equal(shown.join("\n"), sentBy(plan))
      assert.equal(stateOf(ui).structureReview, null)
      assert.deepEqual(messages(ui), ["public.orders is changed."])
    })

    test("SQL longer than the screen scrolls to its end, and is sent whole", async (t) => {
      const ui = await open({ columns, rows })
      const names = Array.from({ length: 80 }, (_, index) => `column_${index + 1}`)
      const long = `ALTER TABLE public.orders\n${names.map((name) => `  DROP COLUMN ${name}`).join(",\n")}`
      planOf = () => Promise.resolve(samplePlan([long], { losses: [loss], warnings: [warning] }))
      await review(ui)
      t.assert.snapshot(ui.screen(), asText)
      const seen = new Set<string>()
      for (let page = 0; page < 20; page++) {
        for (const line of shownSql(ui)) {
          seen.add(line.trim())
        }
        ui.press("ctrl+d")
      }
      assert.match(ui.screen(), /COMMIT;/)
      for (const name of names) {
        assert.ok(
          [...seen].some((line) => line.startsWith(`DROP COLUMN ${name}`)),
          name,
        )
      }
      await go(ui, "g", "g")
      assert.match(ui.screen(), / 1-\d+ of 87 /)
      await go(ui, "G", "enter")
      await go(ui, "y")
      assert.equal(plansOf(ui).at(0)?.statements.at(1)?.sql, long)
    })

    test("Enter asks before a loss, and Enter again runs nothing", async (t) => {
      const ui = await open({ columns, rows })
      planOf = () => Promise.resolve(samplePlan([alter], { losses: [loss] }))
      await review(ui, drop)
      await go(ui, "enter")
      t.assert.snapshot(ui.screen(), asText)
      await go(ui, "enter")
      assert.deepEqual(plansOf(ui), [])
      assert.notEqual(stateOf(ui).structureReview, null)
      assert.deepEqual(stateOf(ui).dialogs, [])
      // Nor does pressing it twice before anything is drawn.
      await go(ui, "enter", "enter")
      assert.deepEqual(plansOf(ui), [])
      await go(ui, "enter")
      await go(ui, "y")
      assert.equal(plansOf(ui).length, 1)
      assert.equal(stateOf(ui).structureReview, null)
    })

    test("a failure is said in the review, with the statement at fault", async (t) => {
      const ui = await open({ columns, rows })
      ui.services.data.structureFailure = {
        ok: false,
        message: 'cannot cast type jsonb\nto "money". Nothing was changed.',
        statement: 1,
        kept: 0,
        error: new PgError({
          severity: "ERROR",
          code: "42804",
          message: "cannot cast",
          detail: "The column has 64 values.",
          hint: 'You might need to specify "USING".',
        }),
      }
      await review(ui)
      await go(ui, "enter")
      t.assert.snapshot(ui.screen(), asText)
      const at = ui.terminal.find("! ALTER TABLE")
      assert.ok(at)
      assert.equal(ui.terminal.cell(at.x, at.y).fg, shownTheme.error)
      assert.equal(stateOf(ui).run.running, false)
      // Nothing was changed: it can run again.
      await go(ui, "enter")
      assert.equal(plansOf(ui).length, 2)
      assert.equal(stateOf(ui).structureReview, null)
    })
  })
}

describe("what is said above the SQL", () => {
  test("where it runs, then the losses, then the warnings, in the colours of each", async () => {
    const ui = await open({ columns: 160, rows: 50 })
    planOf = () => Promise.resolve(samplePlan([alter], { losses: [loss], warnings: [warning] }))
    await review(ui)
    assert.deepEqual(boxOf(ui).slice(0, 4), [
      "Nothing has run yet. This runs on shop-local, in one transaction.",
      loss,
      warning,
      "",
    ])
    for (const [text, color] of [
      [loss, shownTheme.error],
      [warning, shownTheme.warning],
    ] as const) {
      const at = ui.terminal.find(text)
      assert.ok(at)
      assert.equal(ui.terminal.cell(at.x, at.y).fg, color)
    }
  })

  test("without a transaction, that it is kept, and the settings are around", async () => {
    const ui = await open({ columns: 160, rows: 50 })
    planOf = () =>
      Promise.resolve({
        ...samplePlan([], {
          before: ["SET lock_wait_timeout = 5"],
          after: ["SET lock_wait_timeout = 31536000"],
          transaction: false,
        }),
        statements: [{ sql: alter, changes: true }],
        check: "SELECT 'a check'",
        unchanged: { sql: "SHOW CREATE TABLE orders", text: "" },
      })
    await review(ui)
    assert.equal(
      boxOf(ui)[0],
      "Nothing has run yet. This runs on shop-local. It is kept as soon as it has run: ROLLBACK does not undo it.",
    )
    const lines = shownSql(ui)
    assert.equal(lines.at(0)?.trim(), "SET lock_wait_timeout = 5;")
    assert.equal(lines.at(-1)?.trim(), "SET lock_wait_timeout = 31536000;")
    // What is only read is not shown.
    assert.doesNotMatch(ui.screen(), /BEGIN|COMMIT|SHOW CREATE|a check/)
  })

  test("control characters of a name are shown, not sent to the terminal", async () => {
    const ui = await open()
    planOf = () =>
      Promise.resolve(samplePlan(['DROP TABLE "a\u001b[2Jb"'], { losses: ["a\u0007"] }))
    await review(ui, drop)
    assert.match(ui.screen(), /DROP TABLE "a\\x1b\[2Jb"/)
    assert.match(ui.screen(), /a\\x07/)
    await go(ui, "enter")
    const dialog = stateOf(ui).dialogs.at(0)
    assert.equal(dialog?.kind === "confirm" ? dialog.message : "", "a\\x07\nThis cannot be undone.")
  })

  for (const [change, title, done] of [
    [
      { kind: "create-table", relation: orders, columns: [], constraints: [] },
      "Create public.orders",
      "public.orders is created.",
    ],
    [{ kind: "drop-table", relation: orders }, "Drop public.orders", "public.orders is dropped."],
    [
      { kind: "rename-table", relation: orders, name: "sales" },
      "Rename public.orders",
      "public.orders is now public.sales.",
    ],
  ] as const) {
    test(`the title and the end of ${change.kind}`, async () => {
      const ui = await open()
      await review(ui, change)
      assert.ok(ui.screen().includes(`─ ${title} ─`))
      await go(ui, "enter")
      assert.deepEqual(messages(ui), [done])
    })
  }
})

describe("nothing opens", () => {
  /** Starts a change, and gives what was said. */
  async function refused(ui: UiTest, relation: RelationRef | null = orders): Promise<string[]> {
    let opened = 0
    startChange(ui.app, relation, () => {
      opened++
    })
    await ui.settle()
    assert.equal(opened, 0)
    assert.equal(stateOf(ui).structureReview, null)
    assert.deepEqual(stateOf(ui).dialogs, [])
    assert.deepEqual(asked, [])
    return messages(ui)
  }

  const open2 = "A transaction is open. Run COMMIT or ROLLBACK before you change a table."

  for (const [name, relation] of [
    ["a table", orders],
    ["a new table", null],
  ] as const) {
    test(`on a read-only profile, for ${name}`, async () => {
      const ui = await open()
      ui.update((state) => {
        assert.ok(state.profile !== null)
        state.profile = { ...state.profile, readOnly: true }
      })
      assert.deepEqual(await refused(ui, relation), [
        "This profile is read-only. Connect with another one to edit.",
      ])
    })

    test(`while a transaction of the user is open, for ${name}`, async () => {
      const ui = await open()
      await stateOf(ui).session.connection?.query("BEGIN")
      assert.deepEqual(await refused(ui, relation), [open2])
    })

    test(`while a statement runs, for ${name}`, async () => {
      const ui = await open()
      stateOf(ui).run.running = true
      assert.deepEqual(await refused(ui, relation), [
        "A statement is still running. Cancel it first, or wait for it to end.",
      ])
    })

    test(`with an engine that has no form, for ${name}`, async () => {
      const ui = await open({ engine: withoutForms })
      assert.deepEqual(await refused(ui, relation), [
        "The tables of OtherDB cannot be changed from forms. Write the statement in the SQL panel.",
      ])
    })

    test(`without a connection, for ${name}`, async () => {
      const ui = openUiTest()
      asked.length = 0
      assert.match((await refused(ui, relation)).join(), /^Not connected\./)
    })
  }

  test("after a transaction that failed", async () => {
    const ui = await open()
    const { connection } = stateOf(ui).session
    await connection?.query("BEGIN")
    await assert.rejects(connection?.query("SELECT * FROM nowhere") ?? Promise.resolve())
    assert.equal(connection?.transactionState, "failed")
    assert.deepEqual(await refused(ui), [open2])
  })

  test("while rows of the table are queued, and the rows of others do not matter", async () => {
    const ui = await open()
    ui.update(({ queue }) => queue.insert({ schema: "public", name: "customers" }))
    await review(ui)
    assert.notEqual(stateOf(ui).structureReview, null)
    await go(ui, "escape")
    asked.length = 0
    ui.update(({ queue }) => queue.insert(orders))
    assert.deepEqual(await refused(ui), [
      "1 change of public.orders is queued. Apply or discard it first.",
    ])
    ui.update(({ queue }) => {
      queue.insert(orders)
      queue.insert(orders)
    })
    assert.equal(
      (await refused(ui)).at(-1),
      "3 changes of public.orders are queued. Apply or discard them first.",
    )
    // A new table has no rows.
    let opened = 0
    startChange(ui.app, null, ({ table }) => {
      assert.equal(table, null)
      opened++
    })
    assert.equal(opened, 1)
  })

  const onlyTables = "The forms only change tables. Write the statement in the SQL panel."

  test("on a view", async () => {
    const ui = await open()
    const view = { schema: "public", name: "v_monthly_revenue" }
    assert.deepEqual(await refused(ui, view), [onlyTables])
  })

  for (const kind of ["foreign-table", "materialized-view"] as const) {
    test(`on a ${kind}`, async () => {
      const services = createFakeServices()
      const snapshot = services.shop.snapshot()
      services.shop.snapshot = () => ({
        ...snapshot,
        relations: snapshot.relations.map((one) =>
          one.name === "orders" ? { ...one, kind } : one,
        ),
      })
      assert.deepEqual(await refused(await open({ services })), [onlyTables])
    })
  }

  test("on a table of the system", async () => {
    const services = createFakeServices()
    const snapshot = services.shop.snapshot()
    services.shop.snapshot = () => ({
      ...snapshot,
      schemas: snapshot.schemas.map(({ name, system }) => ({
        name,
        system: system || name === "audit",
      })),
    })
    const ui = await open({ services })
    assert.deepEqual(await refused(ui, { schema: "audit", name: "events" }), [onlyTables])
  })

  test("on a table that is gone", async () => {
    const ui = await open()
    const said = await refused(ui, { schema: "public", name: "gone" })
    assert.match(said.join(), /^public\.gone is not among the tables that were read\./)
  })

  test("when a row is queued while the table is read", async () => {
    const ui = await open()
    let opened = 0
    ui.services.catalog.pause()
    startChange(ui.app, orders, () => {
      opened++
    })
    ui.update(({ queue }) => queue.insert(orders))
    ui.services.catalog.resume()
    await ui.settle()
    assert.equal(opened, 0)
    assert.match(messages(ui).join(), /^1 change of public\.orders is queued\./)
  })

  test("twice, when the key is pressed twice while the table is read", async () => {
    const ui = await open()
    ui.services.catalog.pause()
    const start = () =>
      startChange(ui.app, orders, (base) => openStructureReview(ui.app, base, typeChange, null))
    start()
    start()
    ui.services.catalog.resume()
    await ui.settle()
    assert.equal(asked.length, 1)
  })
})

test("a partitioned table can be changed", async () => {
  const services = createFakeServices()
  const snapshot = services.shop.snapshot()
  const kind = "partitioned-table"
  services.shop.snapshot = () => ({
    ...snapshot,
    relations: snapshot.relations.map((one) => (one.name === "orders" ? { ...one, kind } : one)),
  })
  const ui = await open({ services })
  await review(ui)
  assert.notEqual(stateOf(ui).structureReview, null)
})

test("the engine receives the change, and the table with the keys of both directions", async () => {
  const ui = await open()
  await review(ui)
  assert.equal(asked.length, 1)
  const [{ change, table }] = asked as [(typeof asked)[number]]
  assert.deepEqual(change, typeChange)
  assert.equal(table?.relation.name, "orders")
  assert.ok((table?.detail.indexes.length ?? 0) > 0)
  assert.deepEqual(
    table?.foreignKeys.map(({ from, to }) => `${from.name} ${to.name}`),
    ["orders customers", "order_items orders"],
  )
})

describe("the form", () => {
  /** A form with a field for the new type of a column. */
  async function openForm(ui: UiTest): Promise<void> {
    startChange(ui.app, orders, (base) =>
      openChangeForm(ui.app, base, {
        title: "Change a column of public.orders",
        message: "",
        fields: [
          { name: "name", label: "Name", value: "currency" },
          { name: "type", label: "Type", value: "char(3)" },
        ],
        changeOf: ({ type = "" }) =>
          type === "char(3)"
            ? null
            : {
                kind: "change-column",
                relation: orders,
                column: "currency",
                to: { name: null, type, convertWith: null, nullable: null, defaultValue: null },
              },
      }),
    )
    await ui.settle()
  }

  async function fill(ui: UiTest): Promise<void> {
    await openForm(ui)
    ui.press("tab", "ctrl+u")
    ui.terminal.type("money")
    await go(ui, "enter")
  }

  const values = (ui: UiTest) => {
    const dialog = stateOf(ui).dialogs.at(0)
    return dialog?.kind === "form" ? dialog.fields.map(({ value }) => value) : null
  }

  test("is there again after Esc and q, as it was filled", async () => {
    const ui = await open()
    await fill(ui)
    for (const key of ["escape", "q"]) {
      assert.notEqual(stateOf(ui).structureReview, null)
      await go(ui, key)
      assert.equal(stateOf(ui).structureReview, null)
      assert.deepEqual(values(ui), ["currency", "money"])
      await go(ui, "enter")
    }
    assert.equal(asked.length, 3)
    await go(ui, "escape", "escape")
    assert.deepEqual(stateOf(ui).dialogs, [])
    assert.deepEqual(plansOf(ui), [])
  })

  test("is there again after a failure, and says why it failed", async () => {
    const ui = await open()
    await fill(ui)
    const message = 'type "money" is out of fashion'
    ui.services.data.failNext(new PgError({ severity: "ERROR", code: "42704", message }))
    await go(ui, "enter")
    assert.match(ui.screen(), /out of fashion\. Nothing was changed\./)
    await go(ui, "escape")
    assert.deepEqual(values(ui), ["currency", "money"])
    assert.match(ui.screen(), /out of fashion\. Nothing was changed\./)
  })

  test("is there again when the engine refuses the change, with its reason", async () => {
    const ui = await open()
    planOf = () => Promise.reject(new RefusedError("Drop the index orders_currency_idx first."))
    await fill(ui)
    assert.equal(stateOf(ui).structureReview, null)
    assert.deepEqual(values(ui), ["currency", "money"])
    assert.match(ui.screen(), /Drop the index orders_currency_idx first\./)
    assert.deepEqual(plansOf(ui), [])
  })

  test("that changes nothing opens no review, and says so", async () => {
    const ui = await open()
    await openForm(ui)
    await go(ui, "enter")
    assert.deepEqual(asked, [])
    assert.equal(stateOf(ui).structureReview, null)
    assert.match(messages(ui).join(), /^Nothing was changed in the form/)
  })
})

describe("while the engine writes the SQL", () => {
  /** A review whose plan only comes when `give` is called. */
  async function writing(back: GoBack | null = null) {
    const ui = await open()
    let give = (_plan: StructurePlan) => {}
    const signals: (AbortSignal | undefined)[] = []
    planOf = (_change, _table, signal) => {
      signals.push(signal)
      return new Promise((resolve) => {
        give = resolve
      })
    }
    startChange(ui.app, orders, (base) => openStructureReview(ui.app, base, typeChange, back))
    while (signals.length === 0) {
      await reachDriver()
    }
    ui.terminal.settle()
    return { ui, signals, give: (plan: StructurePlan) => give(plan) }
  }

  test("the panels get no key, and Enter runs nothing", async () => {
    const { ui, give } = await writing()
    assert.match(ui.screen(), /The SQL is being written\./)
    assert.match(ui.screen(), /Writing the SQL/)
    ui.press("enter", "e", "y", "j", "x")
    assert.notEqual(stateOf(ui).structureReview, null)
    give(samplePlan([alter]))
    await ui.settle()
    assert.match(ui.screen(), /BEGIN;/)
    assert.deepEqual(plansOf(ui), [])
  })

  test("Esc goes back at once, and the SQL that comes later is for nobody", async () => {
    const reasons: unknown[] = []
    const { ui, signals, give } = await writing((why) => reasons.push(why))
    ui.press("escape")
    assert.equal(signals[0]?.aborted, true)
    assert.equal(stateOf(ui).structureReview, null)
    give(samplePlan([alter]))
    await ui.settle()
    assert.deepEqual(reasons, [null])
    assert.equal(stateOf(ui).structureReview, null)
  })

  for (const key of ["escape", "ctrl+c"]) {
    test(`${key} goes back once when the engine stops, without a word`, async () => {
      const reasons: unknown[] = []
      const ui = await open()
      planOf = (_change, _table, signal) =>
        new Promise((_, reject) => {
          signal?.addEventListener("abort", () => reject(cancelledError()))
        })
      startChange(ui.app, orders, (base) =>
        openStructureReview(ui.app, base, typeChange, (why) => reasons.push(why)),
      )
      while (asked.length === 0) {
        await reachDriver()
      }
      await go(ui, key)
      assert.deepEqual(reasons, [null])
      assert.equal(stateOf(ui).structureReview, null)
      assert.deepEqual(messages(ui), [])
    })
  }
})

describe("while it runs", () => {
  async function running(): Promise<UiTest> {
    const ui = await open()
    await review(ui)
    ui.services.data.pause()
    ui.press("enter")
    await reachDriver()
    ui.terminal.settle()
    return ui
  }

  test("the hint line says so, and no key runs it twice, leaves it or edits it", async () => {
    const ui = await running()
    assert.match(ui.screen(), /Changing public\.orders · Ctrl\+c cancel/)
    assert.doesNotMatch(ui.screen(), /Enter run|e edit|Esc back/)
    ui.press("enter", "e")
    assert.notEqual(stateOf(ui).structureReview, null)
    assert.equal(stateOf(ui).run.running, true)
    ui.services.data.resume()
    await ui.settle()
    assert.equal(plansOf(ui).length, 1)
    assert.equal(stateOf(ui).run.running, false)
  })

  for (const key of ["ctrl+c", "escape", "q"]) {
    test(`${key} cancels, and keeps the review`, async () => {
      const ui = await running()
      await go(ui, key)
      assert.deepEqual(messages(ui), ["Cancelled. Nothing was changed."])
      assert.notEqual(stateOf(ui).structureReview, null)
      assert.equal(stateOf(ui).run.running, false)
      ui.services.data.resume()
      await go(ui, "enter")
      assert.equal(stateOf(ui).structureReview, null)
    })
  }
})

describe("when the table may be changed all the same", () => {
  test("a lost connection says so, reads the tables again, and the SQL does not run twice", async () => {
    const ui = await open()
    await review(ui)
    ui.services.data.failNext(
      new ConnectionError("lost", "The connection was lost: the table may have been changed."),
    )
    const { reads } = stateOf(ui).schema
    await go(ui, "enter")
    assert.match(boxOf(ui).join(" "), /The table may have been changed: read its structure again/)
    assert.doesNotMatch(ui.screen(), /Enter run/)
    assert.equal(stateOf(ui).schema.reads, reads + 1)
    await go(ui, "enter")
    assert.equal(plansOf(ui).length, 1)
    assert.match(messages(ui).join(), /The table may already be changed\. Go back/)
  })

  test("so does a plan of which something stays", async () => {
    const ui = await open()
    await review(ui)
    ui.services.data.structureFailure = {
      ok: false,
      message: "Duplicate. 1 statement of 2 had run, and what it changed stays.",
      statement: 1,
      kept: 1,
      error: null,
    }
    await go(ui, "enter")
    assert.match(ui.screen(), /what it changed stays\./)
    await go(ui, "enter")
    assert.equal(plansOf(ui).length, 1)
  })
})

test("after a change the tables are read again, and a warning of the session is said", async () => {
  const ui = await open()
  await review(ui)
  ui.services.data.structureWarning = "The settings could not be put back. Connect again."
  const { reads } = stateOf(ui).schema
  await go(ui, "enter")
  assert.equal(stateOf(ui).schema.reads, reads + 1)
  assert.deepEqual(messages(ui), [
    "public.orders is changed.",
    "The settings could not be put back. Connect again.",
  ])
})

describe("the other keys", () => {
  test("y copies what is on the screen", async () => {
    const ui = await open()
    await review(ui)
    await go(ui, "y")
    assert.equal(ui.services.clipboard.text, sentBy(samplePlan([alter])))
    assert.deepEqual(messages(ui), ["Copied the SQL."])
    assert.notEqual(stateOf(ui).structureReview, null)
  })

  test("y says when the clipboard fails", async () => {
    const ui = await open()
    await review(ui)
    ui.services.clipboard.failNext(new Error("no display"))
    await go(ui, "y")
    assert.deepEqual(messages(ui), [
      "The SQL was not copied. The system clipboard failed: no display.",
    ])
  })

  test("e puts it in the SQL panel, in a buffer of its own, and runs nothing", async () => {
    const ui = await open()
    const before = stateOf(ui).buffers.list.length
    const gone: unknown[] = []
    await review(ui, typeChange, (why) => gone.push(why))
    await go(ui, "e")
    const { structureReview, focus, editor, buffers, run } = stateOf(ui)
    assert.equal(structureReview, null)
    assert.equal(focus, "sql")
    assert.equal(editor.vim.buffer.text, sentBy(samplePlan([alter])))
    assert.equal(buffers.list.length, before + 1)
    assert.deepEqual(run.results, [])
    assert.deepEqual(plansOf(ui), [])
    assert.deepEqual(gone, [])
  })

  test("? is not theirs, and the panels behind get none", async () => {
    const ui = await open()
    await review(ui)
    await go(ui, "D", "i", "tab", "x")
    assert.notEqual(stateOf(ui).structureReview, null)
    assert.equal(stateOf(ui).cellEditor, null)
    assert.equal(stateOf(ui).queue.changes.length, 0)
  })
})

describe("the connection", () => {
  test("takes the review with it when it closes, without going back to the form", async () => {
    const ui = await open()
    let backs = 0
    await review(ui, typeChange, () => {
      backs++
    })
    ui.app.run(() => disconnect(ui.app))
    await ui.settle()
    assert.equal(stateOf(ui).session.connection, null)
    assert.equal(stateOf(ui).structureReview, null)
    assert.equal(backs, 0)
  })

  /** Leaves `shop-local` for a server that has the same tables. */
  async function leave(ui: UiTest): Promise<void> {
    await go(ui, "g", "1", "j", "enter")
    assert.equal(stateOf(ui).profile?.name, "shop-staging")
  }

  test("a review of another one never runs, nor opens its form", async () => {
    const ui = await open()
    let backs = 0
    await review(ui, typeChange, () => {
      backs++
    })
    const old = stateOf(ui).structureReview
    assert.ok(old)
    ui.update((state) => {
      state.structureReview = null
    })
    await leave(ui)
    // Nothing in the interface can do this: the review goes with its connection.
    ui.update((state) => {
      state.structureReview = old
    })
    await go(ui, "enter")
    assert.match(
      boxOf(ui).join(" "),
      /Nothing was changed: this was made on another connection, not on shop-staging\./,
    )
    assert.deepEqual(plansOf(ui), [])
    assert.equal(stateOf(ui).run.running, false)
    await go(ui, "escape")
    assert.equal(stateOf(ui).structureReview, null)
    assert.equal(backs, 0)
  })

  test("a form that was opened on another one leads to no review", async () => {
    const ui = await open()
    let later = () => {}
    startChange(ui.app, orders, (base) => {
      later = () => openStructureReview(ui.app, base, typeChange, null)
    })
    await ui.settle()
    await leave(ui)
    later()
    await ui.settle()
    assert.equal(stateOf(ui).structureReview, null)
    assert.deepEqual(asked, [])
    assert.match(messages(ui).join(), /This was about a connection that is closed\./)
  })

  test("a table that was being read on another one opens nothing", async () => {
    const ui = await open()
    let opened = 0
    ui.services.catalog.pause()
    startChange(ui.app, orders, () => {
      opened++
    })
    ui.app.run(() => disconnect(ui.app))
    await reachDriver()
    ui.services.catalog.resume()
    await ui.settle()
    assert.equal(opened, 0)
  })
})
