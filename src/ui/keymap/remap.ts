// Applies the `[keys]` section of `config.toml` to a keymap.
import type { ConfigProblem, KeyOverride } from "../../core/index.ts"
import {
  type Action,
  type Binding,
  type Context,
  isTyping,
  type Keymap,
  type Mode,
} from "./keymap.ts"
import { isPrintable, parseKeys } from "./keys.ts"

/** An override that could not be applied, by its place in the list, and why. */
interface Refusal {
  readonly index: number
  readonly reason: string
}

/** Writes the name of an override as in the file: `keys."component:grid".grid.delete-row`. */
function keyOf({ context, action }: KeyOverride): string {
  if (context === null) {
    return `keys.${action}`
  }
  return `keys.${context.includes(":") ? `"${context}"` : context}.${action}`
}

function problemOf(override: KeyOverride, reason: string): ConfigProblem {
  const key = keyOf(override)
  const message = `${override.file}: ${key} is ignored. ${reason}`
  return { file: override.file, line: null, key, message }
}

/** Says what is wrong with an override whatever the other ones are, or returns null. */
function mistakeIn(
  { context, action: id, keys }: KeyOverride,
  actions: readonly Action[],
  contexts: readonly string[],
): string | null {
  const action = actions.find((candidate) => candidate.id === id)
  if (action === undefined) {
    return `There is no action named "${id}". Check its spelling: docs/keys.md lists the actions.`
  }
  if (context !== null && !contexts.includes(context)) {
    return `There is no context named "${context}". The contexts are ${contexts.join(", ")}.`
  }
  if (context === null && keys.length > 0 && action.bindings.length === 0) {
    return "This action has no default keys, so nothing says where the new ones apply. Write it below a context, such as [keys.global]."
  }
  return null
}

/**
 * The binding that an override gives to an action. It applies in the modes of the default keys it
 * replaces. A key that types a character is left out of the modes where it is text, as long as
 * another mode remains.
 */
function bindingOf(action: Action, context: Context, keys: string): Binding {
  const own = action.bindings.filter((binding) => binding.context === context)
  const replaced = own.length > 0 ? own : action.bindings
  const normal: readonly Mode[] = ["normal"]
  const all = [...new Set<Mode>(replaced.flatMap((binding) => binding.modes ?? normal))]
  const modes = all.length > 0 ? all : normal
  const commands = modes.filter((mode) => !isTyping(mode))
  const typesText = isPrintable(parseKeys(keys)[0] ?? "")
  return { context, keys, modes: typesText && commands.length > 0 ? commands : modes }
}

/**
 * Gives every action its default bindings with the overrides over them. Returns the first override
 * that cannot be applied, which leaves the keymap incomplete.
 */
function rebind(keymap: Keymap, overrides: readonly KeyOverride[]): Refusal | null {
  const isReplaced = (id: string, context: Context) =>
    overrides.some(
      (override) =>
        override.action === id && (override.context === null || override.context === context),
    )
  // The default keys come first, so that a conflict is always the fault of an override.
  for (const { id } of keymap.actions()) {
    keymap.unbind(id)
  }
  for (const { id, bindings } of keymap.actions()) {
    for (const binding of bindings) {
      if (!isReplaced(id, binding.context)) {
        keymap.bind(id, binding)
      }
    }
  }
  for (const [index, { action: id, context, keys }] of overrides.entries()) {
    const action = keymap.actions().find((candidate) => candidate.id === id)
    if (action === undefined) {
      continue
    }
    const defaults = [...new Set(action.bindings.map((binding) => binding.context))]
    const targets =
      context === null
        ? defaults.filter(
            (target) => !overrides.some((other) => other.action === id && other.context === target),
          )
        : [context as Context]
    try {
      for (const target of targets) {
        for (const sequence of keys) {
          keymap.bind(id, bindingOf(action, target, sequence))
        }
      }
    } catch (error) {
      return { index, reason: error instanceof Error ? error.message : String(error) }
    }
  }
  return null
}

/**
 * Replaces the default keys of the actions by those of the configuration. An override with a
 * mistake, or whose keys conflict with others in the same context, is left out as a whole and
 * returned as a problem: its action keeps the keys it would have without it.
 *
 * @param places the contexts that exist even when no action has default keys there.
 */
export function applyKeyOverrides(
  keymap: Keymap,
  overrides: readonly KeyOverride[],
  places: readonly Context[],
): readonly ConfigProblem[] {
  if (overrides.length === 0) {
    return []
  }
  const actions = keymap.actions()
  const used = actions.flatMap((action) => action.bindings.map((binding) => binding.context))
  const contexts = [...new Set<string>(["global", ...places, ...used])]
  const problems: ConfigProblem[] = []
  let accepted: KeyOverride[] = []
  for (const override of overrides) {
    const mistake = mistakeIn(override, actions, contexts)
    if (mistake === null) {
      accepted.push(override)
    } else {
      problems.push(problemOf(override, mistake))
    }
  }
  // Leaving one out gives its action other keys back, which can conflict in turn: start again.
  for (;;) {
    const refusal = rebind(keymap, accepted)
    if (refusal === null) {
      return problems
    }
    const refused = accepted[refusal.index]
    if (refused !== undefined) {
      problems.push(problemOf(refused, refusal.reason))
    }
    accepted = accepted.filter((_, index) => index !== refusal.index)
  }
}
