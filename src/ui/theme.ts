import type { Color } from "tui"

/** The colours of the interface, named by what they mean. Nothing else in `src/ui` names one. */
export interface Theme {
  /** What the whole screen is painted with. */
  readonly background: Color
  readonly text: Color
  /** Secondary text: hints, counts, titles of panels without the focus. */
  readonly muted: Color
  /** The border of a panel without the focus. */
  readonly border: Color
  /** The panel with the focus, and what is active in it. */
  readonly focus: Color
  /** Text written on `focus`, `muted` or a status colour. */
  readonly onAccent: Color
  readonly success: Color
  readonly warning: Color
  readonly error: Color
}

/** The palette of the approved prototype. */
export const darkTheme: Theme = {
  background: "#10121a",
  text: "#c5c9d6",
  muted: "#6c7189",
  border: "#343950",
  focus: "#5b9cf5",
  onAccent: "#10121a",
  success: "#86c97f",
  warning: "#e3b65c",
  error: "#e56b78",
}
