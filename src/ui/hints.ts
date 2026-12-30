// The hint line: the most useful keys of what has the focus.
import { widthOf } from "tui"
import type { Focus, Keymap, Mode } from "./keymap/keymap.ts"
import { displayKeys } from "./keymap/keys.ts"

/** A hint as it is written: the keys, then what they do. */
interface HintText {
  readonly label: string
  readonly keys: readonly string[]
  readonly pinned: boolean
}

function hintsOf(keymap: Keymap, mode: Mode, focus: Focus): HintText[] {
  const actions = new Map(keymap.actions().map((action) => [action.id, action]))
  const hints: HintText[] = []
  for (const { action: id, chords } of keymap.reachable(mode, focus)) {
    const action = actions.get(id)
    const hint = action?.hint
    // Only the first keys of an action are shown, so each one is used once.
    if (hint === undefined || !actions.delete(id)) {
      continue
    }
    if (hint.panel !== undefined && hint.panel !== focus.panel) {
      continue
    }
    if (hint.when !== undefined && !hint.when()) {
      continue
    }
    const { label, pinned = false } = hint
    const keys = displayKeys(chords)
    const at = hints.findIndex((other) => other.label === label)
    const same = hints.find((other) => other.label === label)
    if (same === undefined) {
      hints.push({ label, keys: [keys], pinned })
    } else {
      hints[at] = { label, keys: [...same.keys, keys], pinned: same.pinned || pinned }
    }
  }
  return hints
}

const separator = " · "

/**
 * The hints that fit in that many columns, from the innermost context out. The pinned ones are at
 * the end and always there; the others are left out whole, from the last.
 */
export function hintLine(keymap: Keymap, mode: Mode, focus: Focus, columns: number): string {
  const hints = hintsOf(keymap, mode, focus)
  const write = ({ keys, label }: HintText) => `${keys.join(" ")} ${label}`
  const pinned = hints.filter((hint) => hint.pinned).map(write)
  const others = hints.filter((hint) => !hint.pinned).map(write)
  while (others.length > 0 && widthOf([...others, ...pinned].join(separator)) > columns) {
    others.pop()
  }
  return [...others, ...pinned].join(separator)
}
