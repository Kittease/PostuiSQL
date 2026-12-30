// How many colours the interface can use.
import { type ColorDepth, colorDepthOf } from "tui"

/** Terminals known by the name they put in `TERM`, which ssh passes on, unlike `COLORTERM`. */
const truecolorTerms = /^(xterm-(kitty|ghostty|rex)|alacritty|.*-direct)$/

/**
 * The colours of the terminal. `NO_COLOR` turns them off.
 *
 * @param allowed false when `--no-color` was given.
 */
export function colorDepth(
  env: Readonly<Record<string, string | undefined>>,
  platform: string,
  allowed: boolean,
): ColorDepth {
  const { NO_COLOR, COLORTERM, TERM } = env
  const depth = allowed ? colorDepthOf({ NO_COLOR, COLORTERM, TERM }) : "none"
  // The consoles of Windows 10 and later have every colour, and set none of these variables.
  const known = platform === "win32" ? TERM === undefined : truecolorTerms.test(TERM ?? "")
  return depth !== "none" && known ? "truecolor" : depth
}
