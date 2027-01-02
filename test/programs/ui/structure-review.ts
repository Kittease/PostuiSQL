// A change of structure: its form, its review, a refusal, a failure, a loss, a cancellation, a success.
import { createFakeServices } from "../../../src/core/fakes/index.ts"
import {
  type Engine,
  PgError,
  type Profile,
  RefusedError,
  type StructureChange,
} from "../../../src/core/index.ts"
import { engines } from "../../../src/engines/index.ts"
import type { FormValues } from "../../../src/ui/components/dialog.ts"
import { openSample } from "../../../src/ui/demo.ts"
import { openTable } from "../../../src/ui/open-table.ts"
import { openChangeForm, startChange } from "../../../src/ui/structure-changes/start.ts"
import { openStructureReview } from "../../../src/ui/structure-changes/structure-review.ts"
import { engineWith, samplePlan, sampleRules } from "../../../src/ui/structure-changes/testing.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "Type      char(3)",
  "Refused: money.",
  "Nothing has run yet. This runs on shop-local, in one transaction.",
  "ALTER COLUMN currency TYPE text;",
  "! ALTER TABLE public.orders",
  "Hint: Write how to convert it.",
  "Cancelled. Nothing was changed.",
  "public.orders is changed.",
  "This cannot be undone.",
  "public.orders is dropped.",
  "1 change of public.orders is queued. Apply or discard it first.",
  "sent: SET LOCAL lock_timeout = '5s' | DROP TABLE public.orders",
  "SELECT * FROM public.sales;",
  '"outcome":"failed","detail":"cannot be cast","sql":"ALTER TABLE public.orders',
  '"outcome":"cancelled","detail":"","sql":"ALTER TABLE public.orders',
  '"outcome":"done","detail":"DROP TABLE","sql":"DROP TABLE public.orders"',
]

const orders = { schema: "public", name: "orders" }

/** The plan of a change, with a loss for a drop. Refuses the type `money`. */
async function planOf(change: StructureChange) {
  if (change.kind !== "change-column") {
    const losses = ["The table public.orders is dropped, with about 1.0M rows."]
    return samplePlan(["DROP TABLE public.orders"], { losses })
  }
  const type = change.to.type ?? ""
  if (type === "money") {
    throw new RefusedError("Refused: money.")
  }
  return samplePlan([`ALTER TABLE public.orders\n  ALTER COLUMN currency TYPE ${type}`])
}

function changeOf({ type = "" }: FormValues): StructureChange | null {
  return {
    kind: "change-column",
    relation: orders,
    column: "currency",
    to: { name: null, type, convertWith: null, nullable: null, defaultValue: null },
  }
}

export async function run(): Promise<void> {
  const registry = engines as Engine[]
  const engine = engineWith(sampleRules(planOf))
  registry.push(engine)
  const services = createFakeServices()
  const { profiles } = services.config
  profiles.items = profiles.items.map((profile): Profile => {
    const { scope, name, host, port, database, user, sslMode, sslRootCert, readOnly } = profile
    const { id } = engine
    return { scope, name, host, port, database, user, sslMode, sslRootCert, readOnly, engine: id }
  })
  const ui = openUiTest({ services })
  await ui.settle()
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  const { state } = ui.app
  const show = (step: string) => {
    console.log(step, state.structureReview === null, state.dialogs.length, ui.screen())
  }
  const go = async (...keys: string[]) => {
    ui.press(...keys)
    await ui.settle()
    show(keys.join(" "))
  }
  /** Lets the messages go: each one is counted from when it is drawn. */
  const wait = () => {
    for (let count = 0; count < 4; count++) {
      ui.advance(10_000)
    }
  }
  startChange(ui.app, orders, (base) =>
    openChangeForm(ui.app, base, {
      title: "Change a column of public.orders",
      message: "",
      fields: [{ name: "type", label: "Type    ", value: "char(3)" }],
      changeOf,
    }),
  )
  await ui.settle()
  show("form")
  ui.press("ctrl+u")
  ui.terminal.type("money")
  await go("enter")
  ui.press("ctrl+u")
  ui.terminal.type("text")
  await go("enter")
  const error = { severity: "ERROR", code: "42804", message: "cannot be cast" }
  services.data.structureFailure = {
    ok: false,
    message: "cannot be cast. Nothing was changed.",
    statement: 1,
    kept: 0,
    error: new PgError({ ...error, hint: "Write how to convert it." }),
  }
  await go("enter")
  await go("escape")
  await go("enter")
  services.data.pause()
  ui.press("enter")
  await new Promise<void>((resolve) => setTimeout(resolve, 10))
  ui.terminal.settle()
  show("running")
  await go("ctrl+c")
  services.data.resume()
  wait()
  await go("enter")
  startChange(ui.app, orders, (base) =>
    openStructureReview(ui.app, base, { kind: "drop-table", relation: orders }, null),
  )
  await ui.settle()
  await go("y")
  console.log(services.clipboard.text)
  wait()
  await go("enter")
  await go("enter")
  await go("enter")
  await go("y")
  const last = services.data.structurePlans.at(-1)
  console.log(`sent: ${(last?.statements ?? []).map(({ sql }) => sql).join(" | ")}`)
  wait()
  ui.update(() => openTable(ui.app, orders))
  await ui.settle()
  startChange(ui.app, orders, (base) =>
    openStructureReview(
      ui.app,
      base,
      { kind: "rename-table", relation: orders, name: "sales" },
      null,
    ),
  )
  await ui.settle()
  const { tables } = services.shop
  const at = tables.findIndex(({ relation }) => relation.name === "orders")
  const table = tables[at]
  if (table !== undefined) {
    const { detail, viewSql, rows } = table
    tables[at] = { relation: { ...table.relation, name: "sales" }, detail, viewSql, rows }
  }
  await go("enter")
  await go("y")
  for (const [path, text] of services.files.contents) {
    if (path.includes("history")) {
      console.log(text)
    }
  }
  wait()
  ui.update(({ queue }) => queue.insert(orders))
  ui.update(() => startChange(ui.app, orders, () => console.log("opened")))
  await ui.settle()
  show("queued")
  registry.pop()
}
