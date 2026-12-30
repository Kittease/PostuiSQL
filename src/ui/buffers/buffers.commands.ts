// The commands that list, close and create buffers.
import { focusPanel, openObject } from "../actions.ts"
import type { Command } from "../command-line/registry.ts"
import { select } from "../components/dialog.ts"
import type { App } from "../panel.ts"
import { showBuffer } from "./buffers.ts"
import { closeBuffer } from "./close.ts"
import { bufferLabels } from "./titles.ts"

/** After `:format`. */
export const order = 40

/** Lets the user pick a buffer from the list of them all. */
async function pickBuffer(app: App): Promise<void> {
  const { state } = app
  const { list, active } = state.buffers
  const labels = bufferLabels(state)
  const picked = await select(app, {
    title: "Buffers",
    options: list.map(({ id }, index) => ({ value: String(id), label: labels[index] ?? "" })),
    value: String(active),
  })
  if (picked !== null) {
    showBuffer(state, Number(picked))
  }
}

/** `:new`, `:ls` and `:bd`, from any panel. */
export function buffersCommands(app: App): readonly Command[] {
  const { state } = app
  return [
    {
      name: "new",
      description: "open an empty scratch query",
      run: () => {
        openObject(state, { kind: "query", title: "scratch" })
        focusPanel(state, "sql")
      },
    },
    {
      name: "ls",
      description: "list the open buffers, and go to one",
      run: () => app.run(() => pickBuffer(app)),
    },
    {
      name: "bd",
      description: "close the buffer",
      run: () => app.run(() => closeBuffer(app)),
    },
  ]
}
