// The view of `:sessions` on a real server, for the integration tests of each engine.
import assert from "node:assert/strict"
import type { Connection } from "../../src/core/index.ts"
import { goToId, type ListItem } from "../../src/ui/components/list.ts"
import type { TestInterface } from "./interface.ts"

/** Waits until something is true: the view reads again by itself. */
export async function until(ui: TestInterface, what: string, isTrue: () => boolean): Promise<void> {
  const end = Date.now() + 60_000
  while (!isTrue()) {
    assert.ok(Date.now() < end, `${what}\n${ui.screen()}`)
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 20)
    })
    ui.terminal.settle()
  }
}

/** The row of a session in the view, or undefined. */
export function rowOf(ui: TestInterface, { sessionId }: Connection): ListItem | undefined {
  return ui.app.state.sessions?.list.items.find(({ id }) => id.startsWith(`${sessionId} `))
}

/** The text of the row of a session, or nothing when it is not in the view. */
export function labelOf(ui: TestInterface, connection: Connection): string {
  return rowOf(ui, connection)?.label ?? ""
}

/** Puts the cursor on a session. A search could find its number in another one of the server. */
export function goTo(ui: TestInterface, connection: Connection): void {
  const list = ui.app.state.sessions?.list
  const row = rowOf(ui, connection)
  assert.ok(list !== undefined && row !== undefined)
  goToId(list, row.id)
  ui.app.redraw()
  ui.terminal.settle()
}
