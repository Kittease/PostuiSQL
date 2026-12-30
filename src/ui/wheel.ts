// The wheel, for the panels that do not take the mouse themselves.
import type { Key, KeyName, Mouse } from "tui"

/** How many rows a turn of the wheel moves. */
const wheelRows = 3

/**
 * The keys that a turn of the wheel stands for: the arrows that a terminal sends by itself while the
 * mouse is not taken. Without them, taking the mouse would stop the wheel. Empty for a click.
 */
export function arrowsOfWheel({ action }: Mouse): readonly Key[] {
  if (action !== "scroll-up" && action !== "scroll-down") {
    return []
  }
  const name: KeyName = action === "scroll-up" ? "up" : "down"
  return Array.from(
    { length: wheelRows },
    (): Key => ({
      name,
      text: "",
      base: name,
      event: "press",
      ctrl: false,
      alt: false,
      shift: false,
      alone: true,
    }),
  )
}
