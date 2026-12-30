import assert from "node:assert/strict"
import { test } from "node:test"
import { openUiTest } from "../../test/helpers/ui.ts"
import { createFakeServices } from "../core/fakes/index.ts"
import { openSample } from "./demo.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/demo.test.ts
const asText = { serializers: [(value: string) => value] }

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  test(`the demo shows the rows of a table as the prototype does, at ${columns}x${rows}`, async (t) => {
    const ui = openUiTest({ columns, rows })
    ui.app.run(() => openSample(ui.app))
    await ui.settle()
    t.assert.snapshot(ui.screen(), asText)
    ui.press("G", "$")
    await ui.settle()
    t.assert.snapshot(ui.screen(), asText)
  })
}

test("without profiles, the demo opens nothing", async () => {
  const services = createFakeServices()
  services.config.profiles.items = []
  const ui = openUiTest({ services })
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  assert.equal(ui.app.state.grid, null)
  assert.deepEqual(ui.app.state.notifications, [])
})
