import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, shownTheme, type UiTest } from "../../../test/helpers/ui.ts"
import { createFakeServices, type FakeServices } from "../../core/fakes/index.ts"
import { ConnectionError, PgError, type RelationRef } from "../../core/index.ts"
import { focusPanel, openObject } from "../actions.ts"
import { openSample } from "../demo.ts"
import type { StoredRowRef } from "../queue/model.ts"
import { disconnect } from "../session.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/review/review.test.ts
const asText = { serializers: [(value: string) => value] }

const sizes = [
  [80, 24],
  [160, 50],
] as const

const orders: RelationRef = { schema: "public", name: "orders" }
const customers: RelationRef = { schema: "public", name: "customers" }

const order = (id: string): StoredRowRef => ({
  kind: "stored",
  relation: orders,
  key: [{ column: "id", value: id }],
})

/** The rows of `public.orders`, with the focus on them. */
async function open(
  { columns, rows }: { columns?: number; rows?: number } = {},
  services: FakeServices = createFakeServices(),
): Promise<UiTest> {
  const ui = openUiTest({ columns, rows, services })
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  return ui
}

async function go(ui: UiTest, ...keys: string[]): Promise<void> {
  ui.press(...keys)
  await ui.settle()
}

/** Opens the review from the Changes panel. It is there once the tables were read. */
const openReview = (ui: UiTest) => go(ui, "g", "3", "a")

async function command(ui: UiTest, line: string): Promise<void> {
  ui.press(":")
  ui.terminal.type(line)
  await go(ui, "enter")
}

/** Queues an edit of the first row, the deletion of the second one, and a new customer. */
function queueThree(ui: UiTest, from = "paid"): void {
  ui.update(({ queue }) => {
    queue.update(order("1064"), { column: "status", from, to: { kind: "value", value: "void" } })
    queue.delete(order("1063"), [{ column: "status", value: "refunded" }])
    queue.insert(customers, [
      { column: "name", to: { kind: "value", value: "Ada" } },
      { column: "email", to: { kind: "value", value: "ada@example.com" } },
      { column: "country", to: { kind: "value", value: "GB" } },
    ])
  })
}

const stateOf = (ui: UiTest) => ui.app.state
const messages = (ui: UiTest) => stateOf(ui).notifications.map(({ message }) => message)

/** Resolves once `apply` was called: it is then waiting for the fake. */
const reachApply = () => new Promise<void>((resolve) => setImmediate(resolve))

for (const [columns, rows] of sizes) {
  describe(`at ${columns}x${rows}`, () => {
    test("a shows the statements between BEGIN and COMMIT, and writes nothing", async (t) => {
      const ui = await open({ columns, rows })
      queueThree(ui)
      await openReview(ui)
      t.assert.snapshot(ui.screen(), asText)
      assert.deepEqual(ui.services.data.applied, [])
      const { review } = stateOf(ui)
      assert.equal(review?.script.at(0), "BEGIN;")
      assert.equal(review?.script.length, 5)
      assert.equal(review?.script.at(-1), "COMMIT;")
    })

    test("Enter applies, empties the queue and shows the new rows", async () => {
      const ui = await open({ columns, rows })
      queueThree(ui)
      const { queue } = stateOf(ui)
      const { changes } = queue
      await openReview(ui)
      await go(ui, "enter")
      assert.deepEqual(ui.services.data.applied, [changes])
      assert.equal(stateOf(ui).review, null)
      assert.equal(queue.changes.length, 0)
      assert.equal(queue.undo(), false)
      const screen = ui.screen()
      assert.match(screen, /◻ +1064 .* void /)
      assert.doesNotMatch(screen, /~ ◻/)
      assert.doesNotMatch(screen, /◻ +1063 /)
      assert.match(screen, /3 changes applied\./)
      assert.match(screen, /row 1 of 63/)
    })

    test("a failure keeps the queue, marks the change and says why", async (t) => {
      const ui = await open({ columns, rows })
      queueThree(ui, "pending")
      await openReview(ui)
      await go(ui, "enter")
      t.assert.snapshot(ui.screen(), asText)
      assert.equal(stateOf(ui).queue.changes.length, 3)
      assert.deepEqual(ui.services.data.applied, [])
      const at = ui.terminal.find("! UPDATE")
      assert.ok(at)
      assert.equal(ui.terminal.cell(at.x, at.y).fg, shownTheme.error)
    })

    test("a review of another connection writes nothing, and the queue stays", async () => {
      const ui = await open({ columns, rows })
      queueThree(ui)
      await openReview(ui)
      const old = stateOf(ui).review
      assert.ok(old)
      // Another server that has the same tables.
      await go(ui, "escape")
      await go(ui, "g", "1", "j", "enter")
      await go(ui, "y")
      assert.equal(stateOf(ui).profile?.name, "shop-staging")
      queueThree(ui)
      // Nothing in the interface can do this: the review goes with its connection.
      ui.update((state) => {
        state.review = old
      })
      for (const key of ["enter", "a"]) {
        await go(ui, key)
        assert.match(
          ui.screen().replace(/[│╭╮╰╯\s]+/g, " "),
          /Nothing was written: these changes were queued on another connection, not on shop-staging\. Discard them in Changes, then make them again\./,
        )
        assert.match(ui.screen(), /BEGIN;/)
      }
      assert.deepEqual(ui.services.data.applied, [])
      const { queue, review, run } = stateOf(ui)
      assert.equal(queue.changes.length, 3)
      assert.equal(review, old)
      assert.equal(run.running, false)
      // The review of what is queued on this connection is applied.
      await go(ui, "escape")
      await openReview(ui)
      await go(ui, "enter")
      assert.equal(ui.services.data.applied.length, 1)
    })
  })
}

test("a queue of another connection is not written either", async () => {
  const ui = await open()
  queueThree(ui)
  ui.update(({ session }) => {
    session.connectionId += 1
  })
  await openReview(ui)
  await go(ui, "enter")
  assert.match(ui.screen(), /Nothing was written: these changes were queued on another connection/)
  assert.deepEqual(ui.services.data.applied, [])
  assert.equal(stateOf(ui).queue.changes.length, 3)
})

describe("after a failure", () => {
  test("Enter goes to the row of the change, and does not write", async () => {
    const ui = await open()
    ui.update(({ queue }) => {
      queue.delete(order("1064"))
      queue.update(order("1050"), {
        column: "status",
        from: "nope",
        to: { kind: "value", value: "void" },
      })
    })
    await openReview(ui)
    await go(ui, "enter")
    assert.match(ui.screen(), /Failed: public\.orders #1050 status: nope → void/)
    assert.match(ui.screen(), /Enter go to the change · a apply/)
    await go(ui, "enter")
    const { state } = ui.app
    assert.equal(state.review, null)
    assert.equal(state.focus, "results")
    assert.equal(state.grid?.row, 14)
    assert.deepEqual(ui.services.data.applied, [])
    // The list is on it too, to drop it.
    await go(ui, "g", "3", "x")
    assert.deepEqual(
      state.queue.changes.map(({ kind }) => kind),
      ["delete"],
    )
  })

  test("a applies again", async () => {
    const ui = await open()
    queueThree(ui)
    ui.services.data.failNext(
      new PgError({ severity: "ERROR", code: "53100", message: "disk full" }),
    )
    await openReview(ui)
    await go(ui, "enter")
    assert.match(ui.screen(), /disk full\. Nothing was written\./)
    await go(ui, "a")
    assert.equal(ui.services.data.applied.length, 1)
    assert.equal(stateOf(ui).review, null)
  })

  test("the server is quoted with its detail and hint, on whole lines", async () => {
    const ui = await open()
    queueThree(ui)
    ui.services.data.failNext(
      new PgError({
        severity: "ERROR",
        code: "23503",
        message: "violates foreign key\nconstraint",
        detail: "Key (id)=(1063) is still used.",
        hint: "Delete the items first.",
      }),
    )
    await openReview(ui)
    await go(ui, "enter")
    const screen = ui.screen()
    assert.match(screen, /│ violates foreign key constraint\. Nothing was written\. /)
    assert.match(screen, /│ Detail: Key \(id\)=\(1063\) is still used\. /)
    assert.match(screen, /│ Hint: Delete the items first\. /)
    // No change is at fault: Enter only closes.
    assert.doesNotMatch(screen, /go to the change/)
    await go(ui, "enter")
    assert.equal(stateOf(ui).review, null)
    assert.equal(stateOf(ui).focus, "changes")
    assert.deepEqual(ui.services.data.applied, [])
  })

  test("a very long reason leaves half of the box to the SQL", async () => {
    const ui = await open()
    queueThree(ui)
    const error = { severity: "ERROR", code: "P0001", message: "too long ".repeat(500) }
    ui.services.data.failNext(new PgError(error))
    await openReview(ui)
    await go(ui, "enter")
    assert.match(ui.screen(), /too long…? *…/)
    assert.match(ui.screen(), /BEGIN;/)
  })

  test("a connection lost during COMMIT is not said to have written nothing", async () => {
    const ui = await open()
    queueThree(ui)
    const lost = "The connection was lost: they may have been written."
    ui.services.data.failNext(new ConnectionError("lost", lost))
    await openReview(ui)
    await go(ui, "enter")
    assert.match(ui.screen(), /they may have been written\./)
    assert.doesNotMatch(ui.screen(), /Nothing was written/)
    assert.equal(stateOf(ui).queue.changes.length, 3)
  })
})

describe("the review", () => {
  test("opens with :w too, from any panel", async () => {
    const ui = await open()
    queueThree(ui)
    await command(ui, "w")
    assert.match(ui.screen(), /─ Review 3 changes ─/)
  })

  test("opens from the question asked when quitting", async () => {
    const ui = await open()
    queueThree(ui)
    await go(ui, "q")
    await go(ui, "enter")
    assert.match(ui.screen(), /─ Review 3 changes ─/)
    assert.equal(ui.stops(), 0)
  })

  test("closes with Escape and q, and the queue stays", async () => {
    const ui = await open()
    queueThree(ui)
    for (const key of ["escape", "q"]) {
      await openReview(ui)
      assert.notEqual(stateOf(ui).review, null)
      await go(ui, key)
      assert.equal(stateOf(ui).review, null)
      assert.equal(stateOf(ui).queue.changes.length, 3)
      assert.equal(ui.stops(), 0)
    }
  })

  test("scrolls, and gives no key to the panels", async () => {
    const ui = await open()
    ui.update(({ queue }) => {
      for (let id = 1; id <= 40; id++) {
        queue.delete(order(String(id)))
      }
    })
    await openReview(ui)
    assert.match(ui.screen(), / 1-18 of 123 /)
    await go(ui, "3", "j")
    assert.match(ui.screen(), / 4-21 of 123 /)
    await go(ui, "G")
    assert.match(ui.screen(), /│ {3}COMMIT; /)
    await go(ui, "g", "g", "x", "D", "u", "tab")
    assert.match(ui.screen(), / 1-18 of 123 /)
    assert.equal(stateOf(ui).queue.changes.length, 40)
    assert.equal(stateOf(ui).focus, "changes")
  })

  test("shows the end of a long value", async () => {
    const ui = await open()
    ui.update(({ queue }) => {
      queue.insert(customers, [
        { column: "name", to: { kind: "value", value: `${"many words ".repeat(9000)}the end` } },
      ])
    })
    await openReview(ui)
    assert.match(ui.screen(), /, more below /)
    await go(ui, "G")
    assert.match(ui.screen(), /the end'\)/)
  })

  test("warns about tables that refer to each other", async () => {
    const services = createFakeServices()
    const snapshot = services.shop.snapshot()
    const [key] = snapshot.foreignKeys
    assert.ok(key)
    services.shop.snapshot = () => {
      const { from, to } = key
      return { ...snapshot, foreignKeys: [key, { ...key, from: to, to: from }] }
    }
    const ui = await open({}, services)
    ui.update(({ queue }) => {
      queue.insert(key.from)
      queue.insert(key.to)
    })
    await openReview(ui)
    assert.match(ui.screen(), /Foreign keys form a cycle/)
  })
})

describe("while the statements run", () => {
  async function applying(): Promise<UiTest> {
    const ui = await open()
    queueThree(ui)
    await openReview(ui)
    ui.services.data.pause()
    ui.press("enter")
    await reachApply()
    ui.terminal.settle()
    return ui
  }

  test("the hint line says so, and no key applies twice or closes", async () => {
    const ui = await applying()
    assert.match(ui.screen(), /Applying 3 changes · Ctrl\+c cancel/)
    assert.doesNotMatch(ui.screen(), /Enter apply/)
    ui.press("enter")
    assert.equal(stateOf(ui).run.running, true)
    ui.services.data.resume()
    await ui.settle()
    assert.equal(ui.services.data.applied.length, 1)
    assert.equal(stateOf(ui).run.running, false)
  })

  for (const key of ["ctrl+c", "escape"]) {
    test(`${key} cancels, and keeps the queue and the review`, async () => {
      const ui = await applying()
      await go(ui, key)
      assert.deepEqual(messages(ui), ["Cancelled. Nothing was written."])
      assert.notEqual(stateOf(ui).review, null)
      assert.equal(stateOf(ui).queue.changes.length, 3)
      assert.equal(stateOf(ui).run.running, false)
      ui.services.data.resume()
      await go(ui, "enter")
      assert.equal(ui.services.data.applied.length, 1)
    })
  }
})

describe("nothing is reviewed", () => {
  test("without changes", async () => {
    const ui = await open()
    await openReview(ui)
    assert.deepEqual(messages(ui), ["There is nothing to apply."])
    assert.equal(stateOf(ui).review, null)
  })

  test("without a connection", async () => {
    const ui = openUiTest()
    queueThree(ui)
    await openReview(ui)
    assert.match(messages(ui).join(), /^Not connected\./)
    assert.equal(stateOf(ui).review, null)
  })

  test("on a read-only profile", async () => {
    const ui = await open()
    queueThree(ui)
    ui.update((state) => {
      assert.ok(state.profile !== null)
      state.profile = { ...state.profile, readOnly: true }
    })
    await openReview(ui)
    assert.match(messages(ui).join(), /^This profile is read-only\./)
    assert.doesNotMatch(ui.screen(), /review and apply/)
    ui.advance(60_000)
    await command(ui, "w")
    assert.match(messages(ui).join(), /^This profile is read-only\./)
    assert.equal(stateOf(ui).review, null)
  })

  test("while a transaction of the user is open", async () => {
    const ui = await open()
    queueThree(ui)
    await stateOf(ui).session.connection?.query("BEGIN")
    await openReview(ui)
    assert.match(messages(ui).join(), /^A transaction is open\./)
    assert.equal(stateOf(ui).review, null)
  })
})

describe("with the other features", () => {
  test("the review names the database in use when it is not the one of the profile", async () => {
    const ui = await open()
    await command(ui, "db postgres")
    queueThree(ui)
    await openReview(ui)
    assert.equal(stateOf(ui).session.connection?.target.database, "postgres")
    assert.match(ui.screen(), /This runs on shop-local\/postgres, in one /)
  })

  test("the Chart tab reads its rows again", async () => {
    const ui = await open()
    const sql = "-- @chart table\nSELECT id, status FROM public.orders ORDER BY id DESC LIMIT 2;"
    ui.update((state) => {
      openObject(state, { kind: "query", title: "scratch" }, sql)
      focusPanel(state, "sql")
    })
    await go(ui, "enter")
    ui.update((state) => {
      state.tab = "chart"
    })
    await ui.settle()
    const status = () => stateOf(ui).chart.loaded?.rows[0]?.[1]
    assert.equal(status(), "paid")
    queueThree(ui)
    await openReview(ui)
    await go(ui, "enter")
    assert.equal(status(), "void")
  })

  test("a value being typed when the review opened is not queued on the new rows", async () => {
    const ui = await open()
    queueThree(ui)
    ui.press(":")
    ui.terminal.type("w")
    // The tables are read before the review opens.
    ui.press("enter", "g", "6", "l", "i")
    assert.notEqual(stateOf(ui).cellEditor, null)
    await ui.settle()
    assert.notEqual(stateOf(ui).review, null)
    await go(ui, "enter")
    assert.equal(stateOf(ui).cellEditor, null)
    assert.match(messages(ui).join(), /the value being typed was not queued/)
  })
})

describe("while a report is open", () => {
  async function openWithReport(from?: string): Promise<UiTest> {
    const ui = await open()
    queueThree(ui, from)
    await command(ui, "report sales-dashboard")
    assert.notEqual(stateOf(ui).report.opened, null)
    return ui
  }

  test("its queries are not taken for a transaction of the user", async () => {
    const ui = await openWithReport()
    const connection = ui.services.connections.current
    assert.ok(connection)
    ui.press("r")
    for (let turn = 0; turn < 1000 && connection.transactionState === "idle"; turn++) {
      await Promise.resolve()
    }
    assert.equal(connection.transactionState, "in-transaction")
    ui.press("g", "3", "a")
    await ui.settle()
    assert.deepEqual(messages(ui), [])
    assert.notEqual(stateOf(ui).review, null)
    await go(ui, "enter")
    assert.equal(ui.services.data.applied.length, 1)
  })

  test("going to the change that failed closes the report, which hides its row", async () => {
    const ui = await openWithReport("pending")
    await openReview(ui)
    await go(ui, "enter")
    await go(ui, "enter")
    const { report, focus, grid } = stateOf(ui)
    assert.equal(report.opened, null)
    assert.equal(focus, "results")
    assert.equal(grid?.row, 0)
    assert.match(ui.screen(), /~ ◻ +1064 /)
  })
})

test("the review closes with the connection", async () => {
  const ui = await open()
  queueThree(ui)
  await openReview(ui)
  ui.app.run(() => disconnect(ui.app))
  // The question about the queued changes.
  await ui.settle()
  await go(ui, "y")
  assert.equal(stateOf(ui).session.connection, null)
  assert.equal(stateOf(ui).review, null)
})

test("nothing is applied while a statement runs", async () => {
  const ui = await open()
  queueThree(ui)
  await openReview(ui)
  stateOf(ui).run.running = true
  await go(ui, "enter")
  assert.match(messages(ui).join(), /^A statement is still running\./)
  assert.deepEqual(ui.services.data.applied, [])
  assert.notEqual(stateOf(ui).review, null)
})

test("the review is of the changes there are once the tables were read", async () => {
  const ui = await open()
  queueThree(ui)
  ui.services.catalog.pause()
  ui.press("g", "3", "a", "x")
  ui.services.catalog.resume()
  await ui.settle()
  assert.equal(stateOf(ui).review?.changes.length, 2)
})
