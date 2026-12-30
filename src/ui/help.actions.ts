import { openHelp, scrollHelp } from "./help.ts"
import type { Action } from "./keymap/keymap.ts"
import type { App } from "./panel.ts"

/** Last, so that its keys end the help. */
export const order = 1000

/** The actions that open the help, and those that work while it is open. */
export function helpActions(app: App): readonly Action[] {
  const context = "component:help"
  const halfPage = (visible: number) => Math.max(1, visible >> 1)
  return [
    {
      id: "app.help",
      description: "show the keys",
      hint: { label: "help", pinned: true },
      bindings: [{ context: "global", keys: "?" }],
      run: () => openHelp(app),
    },
    {
      id: "help.down",
      description: "scroll down",
      hint: { label: "scroll" },
      bindings: [
        { context, keys: "j" },
        { context, keys: "down" },
      ],
      run: ({ count }) => scrollHelp(app, () => count),
    },
    {
      id: "help.up",
      description: "scroll up",
      hint: { label: "scroll" },
      bindings: [
        { context, keys: "k" },
        { context, keys: "up" },
      ],
      run: ({ count }) => scrollHelp(app, () => -count),
    },
    {
      id: "help.half-page-down",
      description: "scroll half a page down",
      bindings: [
        { context, keys: "ctrl+d" },
        { context, keys: "pagedown" },
      ],
      run: ({ count }) => scrollHelp(app, (visible) => count * halfPage(visible)),
    },
    {
      id: "help.half-page-up",
      description: "scroll half a page up",
      bindings: [
        { context, keys: "ctrl+u" },
        { context, keys: "pageup" },
      ],
      run: ({ count }) => scrollHelp(app, (visible) => -count * halfPage(visible)),
    },
    {
      id: "help.top",
      description: "go to the start",
      bindings: [{ context, keys: "gg" }],
      run: () => scrollHelp(app, () => Number.NEGATIVE_INFINITY),
    },
    {
      id: "help.bottom",
      description: "go to the end",
      bindings: [{ context, keys: "G" }],
      run: () => scrollHelp(app, () => Number.POSITIVE_INFINITY),
    },
    {
      id: "help.close",
      description: "close the help",
      hint: { label: "close", pinned: true },
      bindings: [
        { context, keys: "escape" },
        { context, keys: "?" },
        { context, keys: "q" },
      ],
      run: () => {
        app.state.help = null
      },
    },
  ]
}
