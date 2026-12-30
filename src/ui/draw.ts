import {
  type Color,
  drawBox,
  type Frame,
  mergeStyles,
  paint,
  type Rect,
  type StyleInput,
  text,
  truncate,
  wrap,
} from "tui"
import type { Theme } from "./theme.ts"

/** A part of the screen to draw in. What does not fit in `rect` is cut. */
export interface Area {
  readonly frame: Frame
  readonly theme: Theme
  readonly rect: Rect
}

/**
 * Completes a style with the text and background colours of the theme. Text that would have the
 * colour of its background gets the one of plain text: in the terminal theme, `muted` and
 * `selection` are the same grey.
 */
export function styleOn(theme: Theme, style: StyleInput): StyleInput {
  const { fg = theme.text, bg = theme.background } = style
  const hidden = fg === bg && fg !== "default"
  return mergeStyles(style, { fg: hidden ? theme.text : fg, bg })
}

/**
 * Writes one line and returns the column after it. Columns and rows are counted from the top left
 * of the area. `styleOn` completes the style.
 */
export function put(
  area: Area,
  column: number,
  row: number,
  value: string,
  style: StyleInput = {},
): number {
  const { frame, theme, rect } = area
  if (row < 0 || row >= rect.rows || column >= rect.columns) {
    return column
  }
  return text(frame, rect.x + column, rect.y + row, value, styleOn(theme, style), rect) - rect.x
}

/** Writes a sentence from the top of the area, on as many lines as it needs. */
export function putMessage(area: Area, message: string, style?: StyleInput): void {
  const { theme, rect } = area
  for (const [row, line] of wrap(message, Math.max(1, rect.columns)).entries()) {
    put(area, 0, row, truncate(line, rect.columns), style ?? { fg: theme.muted })
  }
}

/**
 * Draws an empty box over what is behind the area, with a title in its border. Returns the area
 * inside, one column away from the border.
 */
export function drawOverlay(area: Area, title: string, color: Color = area.theme.focus): Area {
  const { frame, theme, rect } = area
  const surface = { bg: theme.overlay, fg: color }
  frame.cursor = null
  paint(frame, rect, surface)
  const inner = drawBox(frame.cells, rect, {
    border: "rounded",
    style: frame.styles.style(surface),
  })
  const shown = truncate(title, Math.max(0, rect.columns - 6))
  put(area, 2, 0, ` ${shown} `, { bg: theme.overlay, bold: true })
  return {
    frame,
    theme,
    rect: {
      x: inner.x + 1,
      y: inner.y,
      columns: Math.max(0, inner.columns - 2),
      rows: inner.rows,
    },
  }
}
