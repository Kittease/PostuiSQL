// What the demo shows at start.
import { activeProfile, type RelationRef, targetOf } from "../core/index.ts"
import { openTable } from "./open-table.ts"
import type { App } from "./panel.ts"
import { showConnection } from "./session.ts"

const sample: RelationRef = { schema: "public", name: "orders" }

/** Connects to the first profile and shows the rows of a table. */
export async function openSample(app: App): Promise<void> {
  const { config, connections } = app.services
  const profiles = await config.profiles.list()
  const [profile] = profiles.value
  if (profile === undefined) {
    return
  }
  const connection = await connections.connect(targetOf(profile), null)
  showConnection(app, activeProfile(profile), connection)
  await openTable(app, sample)
}
