import { helpSearchComponent } from "./focus.ts"
import { openHelp, scrollHelp } from "./help.ts"
import { clearHelpSearch, searchHelp } from "./help-search.ts"
import type { Action, Binding } from "./keymap/keymap.ts"
import { endSearch } from "./list.actions.ts"
import type { App } from "./panel.ts"

/** Last, so that its keys end the help. */
export const order = 1000

/** The actions that open the help, and those that work while it is open. */
export function helpActions(app: App): readonly Action[] {
  const context = "component:help"
  /** Keys that work while the search is typed too: they type nothing. */
  const whileTyping = (keys: string): Binding => ({
    context: `component:${helpSearchComponent}`,
    keys,
    modes: ["command"],
  })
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
      bindings: [{ context, keys: "j" }, { context, keys: "down" }, whileTyping("down")],
      run: ({ count }) => scrollHelp(app, () => count),
    },
    {
      id: "help.up",
      description: "scroll up",
      hint: { label: "scroll" },
      bindings: [{ context, keys: "k" }, { context, keys: "up" }, whileTyping("up")],
      run: ({ count }) => scrollHelp(app, () => -count),
    },
    {
      id: "help.half-page-down",
      description: "scroll half a page down",
      bindings: [
        { context, keys: "ctrl+d" },
        { context, keys: "pagedown" },
        whileTyping("pagedown"),
      ],
      run: ({ count }) => scrollHelp(app, (visible) => count * halfPage(visible)),
    },
    {
      id: "help.half-page-up",
      description: "scroll half a page up",
      bindings: [{ context, keys: "ctrl+u" }, { context, keys: "pageup" }, whileTyping("pageup")],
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
      id: "help.search",
      description: "search the keys and the commands",
      hint: { label: "search" },
      bindings: [{ context, keys: "/" }],
      run: () => searchHelp(app.state),
    },
    {
      id: "help.keep-search",
      description: "keep only what was found",
      hint: { label: "keep" },
      bindings: [whileTyping("enter")],
      run: () => endSearch(app.state),
    },
    {
      id: "help.clear-search",
      description: "show everything again",
      hint: { label: "show all" },
      bindings: [{ context: `component:${helpSearchComponent}`, keys: "escape" }],
      run: () => clearHelpSearch(app.state),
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
