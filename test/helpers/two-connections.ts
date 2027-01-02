// The interface with two connections to databases that have the same tables, opened without any key, so
// that a test about what they do does not depend on how they are opened.
import { createFakeServices } from "../../src/core/fakes/index.ts"
import { type Profile, profileWithName, type RelationRef } from "../../src/core/index.ts"
import { openTable } from "../../src/ui/open-table.ts"
import type { ActionSet, App } from "../../src/ui/panel.ts"
import { connectTo } from "../../src/ui/session.ts"
import { openUiTest, type UiTest } from "./ui.ts"

/** The table that is open in both. */
export const orders: RelationRef = { schema: "public", name: "orders" }

/** A write that the fakes accept, and that asks no question. */
export const update = "update orders set status = 'paid' where id < 4"

/** The interface, with the app of each connection. `ui.app` is always the first one. */
export interface TwoConnections {
  readonly ui: UiTest
  /** On `shop-local`, which opened first. */
  readonly first: App
  /** On `shop-prod`, which can be written to here. It is on the screen. */
  readonly second: App
}

/** Connects an app to a profile and opens the rows of the orders. */
async function openRows(ui: UiTest, app: App, profile: Profile): Promise<void> {
  app.run(() => connectTo(app, profile))
  await ui.settle()
  openTable(app, orders)
  app.redraw()
  await ui.settle()
}

/**
 * Opens the interface with both connections, each on the rows of its orders.
 *
 * @param actions added to those of the app.
 */
export async function openTwoConnections(
  columns = 80,
  rows = 24,
  actions: ActionSet = () => [],
): Promise<TwoConnections> {
  const services = createFakeServices()
  const [local] = services.config.profiles.items
  if (local === undefined) {
    throw new Error("The sample has no profile.")
  }
  // The one of the sample only reads.
  const prod = profileWithName(local, "shop-prod")
  services.config.profiles.items = [local, prod]
  services.shop.respond(update, { command: "UPDATE 3" })
  const ui = openUiTest({ columns, rows, services, actions })
  await ui.settle()
  const first = ui.app
  await openRows(ui, first, local)
  const second = first.workspaces.open()
  await openRows(ui, second, prod)
  return { ui, first, second }
}
