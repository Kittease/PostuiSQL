// Applies the settings of `config.toml` about colours: the built-in theme and the `[theme]` section.
import type { Color } from "tui"
import type { ConfigProblem, Settings, ThemeOverride } from "../core/index.ts"
import {
  colorFormats,
  colorsOf,
  darkTheme,
  mapColors,
  parseColor,
  type Theme,
  themes,
} from "./theme.ts"

/** The names that `[theme]` and `:set theme.<token>` accept. */
export const tokenNames: readonly string[] = [...colorsOf(darkTheme).keys()]

/** Says what is wrong with the colour given to a token, or returns null. */
export function colorMistake(token: string, color: string): string | null {
  if (!tokenNames.includes(token)) {
    return `There is no colour named "${token}". docs/config.md lists them.`
  }
  return parseColor(color) === undefined
    ? `"${color}" is not a colour. Write ${colorFormats}.`
    : null
}

function problemOf({ token, file }: ThemeOverride, reason: string): ConfigProblem {
  const key = `theme.${token}`
  return { file, line: null, key, message: `${file}: ${key} is ignored. ${reason}` }
}

/** The colours that settings ask for, and what is wrong with them. */
export interface ThemeOfSettings {
  readonly theme: Theme
  /** The colours that were ignored: their tokens keep the colour of the built-in theme. */
  readonly problems: readonly ConfigProblem[]
}

/** Puts the colours of single tokens over the built-in theme of the settings. */
export function themeOf(settings: Settings): ThemeOfSettings {
  const colors = new Map<string, Color>()
  const problems: ConfigProblem[] = []
  for (const override of settings.theme) {
    const mistake = colorMistake(override.token, override.color)
    const color = parseColor(override.color)
    if (mistake !== null) {
      problems.push(problemOf(override, mistake))
    } else if (color !== undefined) {
      colors.set(override.token, color)
    }
  }
  const theme = mapColors(themes[settings.ui.theme], (token, color) => colors.get(token) ?? color)
  return { theme, problems }
}
