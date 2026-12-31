// `:set`, which changes a setting until the app closes.
import {
  type SettingDefinition,
  type SettingValue,
  settingDefinitions,
  withThemeColor,
} from "../core/index.ts"
import { changeSettings, notify } from "./actions.ts"
import type { Command } from "./command-line/registry.ts"
import type { App } from "./panel.ts"
import type { AppState } from "./state.ts"
import { colorsOf, formatColor } from "./theme.ts"
import { colorMistake } from "./theme-settings.ts"

/** After the commands of the shell. */
export const order = 20

const themePrefix = "theme."

function keyOf({ section, name }: SettingDefinition): string {
  return `${section}.${name}`
}

/** What was typed, without the quotes around it if any: they are needed for empty text only. */
function unquoted(text: string): string {
  return /^(["']).*\1$/s.test(text) && text.length > 1 ? text.slice(1, -1) : text
}

/** Reads a typed value as the type of the setting. What is not of that type stays a text. */
function typedValue({ defaultValue }: SettingDefinition, typed: string): SettingValue {
  if (typeof defaultValue === "boolean" && (typed === "true" || typed === "false")) {
    return typed === "true"
  }
  if (typeof defaultValue === "number" && /^\d+$/.test(typed)) {
    return Number(typed)
  }
  return unquoted(typed)
}

function shown(value: SettingValue | null): string {
  return value === null ? "not set" : value === "" ? "empty" : String(value)
}

/** Changes the colour of a token, or says which one it has when none is given. */
function setColor(state: AppState, token: string, typed: string): void {
  const key = themePrefix + token
  const current = colorsOf(state.theme).get(token)
  if (typed === "" && current !== undefined) {
    notify(state, `${key} is ${formatColor(current)}. Type :set ${key} <colour> to change it.`)
    return
  }
  const color = unquoted(typed)
  const mistake = colorMistake(token, color)
  if (mistake !== null) {
    notify(state, mistake, "error")
    return
  }
  changeSettings(state, withThemeColor(state.settings, token, color, ":set"))
  notify(state, `${key} is ${color} until you quit.`, "success")
}

function set(state: AppState, argument: string): void {
  const space = argument.search(/\s/)
  const key = space < 0 ? argument : argument.slice(0, space)
  const typed = space < 0 ? "" : argument.slice(space).trim()
  if (key.startsWith(themePrefix)) {
    setColor(state, key.slice(themePrefix.length), typed)
    return
  }
  if (key === "keys" || key.startsWith("keys.")) {
    notify(state, "Keys are read when PostuiSQL opens. Change them in config.toml.", "error")
    return
  }
  const definition = settingDefinitions.find((candidate) => keyOf(candidate) === key)
  if (definition === undefined) {
    const keys = [...settingDefinitions.map(keyOf), `${themePrefix}<token>`].join(", ")
    notify(state, `There is no setting "${key}". Choose one of: ${keys}.`, "error")
    return
  }
  if (typed === "") {
    const value = shown(definition.read(state.settings))
    notify(state, `${key} is ${value}. Type :set ${key} <value> to change it.`)
    return
  }
  const changed = definition.apply(state.settings, typedValue(definition, typed))
  if (changed === undefined) {
    notify(state, `${key} must be ${definition.expected}.`, "error")
    return
  }
  changeSettings(state, changed)
  if (key === "layout.main") {
    state.panelSizes.settingWins = true
  }
  notify(state, `${key} is ${shown(definition.read(changed))} until you quit.`, "success")
}

/** The command that changes settings. */
export function settingsCommands({ state }: App): readonly Command[] {
  return [
    {
      name: "set",
      argument: "<key> <value>",
      description: "change a setting until you quit, or show it",
      run: (argument) => set(state, argument),
    },
  ]
}
