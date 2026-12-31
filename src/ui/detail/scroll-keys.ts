// The keys that scroll a long text shown over the panels, whatever the text is.
import type { Action, Binding, Hint, Invocation } from "../keymap/keymap.ts"

/** A text that is longer than the screen. */
export interface Scrollable {
  /** Moves by a number of rows. */
  scroll: (distance: number) => void
  /** Moves by a number of pages. */
  scrollPages: (pages: number) => void
  /** Puts a row at the top, or shows the last page when it is on it. */
  goTo: (index: number) => void
}

/** What the keys scroll. */
export interface ScrollTarget {
  /** The component that has the focus, which is also the start of the ids of the actions. */
  readonly component: string
  /** What is scrolled, in the descriptions: `the value`. */
  readonly noun: string
  /** The text, or null while it is not on the screen. */
  readonly current: () => Scrollable | null
  /** Whether the hint line shows the keys. Unset, it always does. */
  readonly when?: () => boolean
}

/** The actions that scroll a text, with the same keys everywhere. */
export function scrollActions({ component, noun, current, when }: ScrollTarget): readonly Action[] {
  function action(
    name: string,
    description: string,
    keys: readonly string[],
    run: (text: Scrollable, invocation: Invocation) => void,
    hint?: Hint,
  ): Action {
    const made: Action = {
      id: `${component}.${name}`,
      description,
      bindings: keys.map((one): Binding => ({ context: `component:${component}`, keys: one })),
      run: (invocation) => {
        const text = current()
        if (text !== null) {
          run(text, invocation)
        }
      },
    }
    if (hint !== undefined) {
      made.hint = hint
    }
    return made
  }
  const scroll: Hint = when === undefined ? { label: "scroll" } : { label: "scroll", when }
  return [
    action(
      "down",
      `scroll ${noun} down`,
      ["j", "down"],
      (text, { count }) => text.scroll(count),
      scroll,
    ),
    action(
      "up",
      `scroll ${noun} up`,
      ["k", "up"],
      (text, { count }) => text.scroll(-count),
      scroll,
    ),
    action("half-page-down", `scroll ${noun} half a page down`, ["ctrl+d"], (text, { count }) =>
      text.scrollPages(count / 2),
    ),
    action("half-page-up", `scroll ${noun} half a page up`, ["ctrl+u"], (text, { count }) =>
      text.scrollPages(-count / 2),
    ),
    action("page-down", `scroll ${noun} a page down`, ["ctrl+f", "pagedown"], (text, { count }) =>
      text.scrollPages(count),
    ),
    action("page-up", `scroll ${noun} a page up`, ["ctrl+b", "pageup"], (text, { count }) =>
      text.scrollPages(-count),
    ),
    action(
      "start",
      `show the start of ${noun}, or a given row`,
      ["gg", "home"],
      (text, { count }) => text.goTo(count - 1),
    ),
    action(
      "end",
      `show the end of ${noun}, or a given row`,
      ["G", "end"],
      (text, { count, counted }) => text.goTo(counted ? count - 1 : Number.POSITIVE_INFINITY),
    ),
  ]
}
