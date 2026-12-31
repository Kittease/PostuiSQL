// Draws the theme picker in a corner, so that most of the app can be seen in the theme.
import { type Rect, widthOf } from "tui"
import { type Settings, themeNames, withThemeName } from "../../core/index.ts"
import { drawList, putLabel, type RowArea } from "../components/list-view.ts"
import { type Area, drawOverlay, put } from "../draw.ts"
import type { AppState } from "../state.ts"
import { overlayTheme, type Theme } from "../theme.ts"
import { colorMistake, themeOf } from "../theme-settings.ts"
import type { ThemePicker } from "./theme-picker.ts"

/** The rows and the columns of the box around its content. */
const frameRows = 2
const frameColumns = 4

/** The columns before a name: the mark of the cursor, then the one of the theme in use. */
const gutter = 4

const nameColumns = Math.max(...themeNames.map((name) => widthOf(name)))

/** What a sample shows: a text, then a mark in each colour. */
const sampleText = " Abc "
const sampleMark = "■"
const sampleColors = 5
const sampleColumns = widthOf(sampleText) + 2 * sampleColors

const overridesNote = "Your [theme] colours stay on top."

/** Whether the user gave colours of their own to some tokens, which hide those of the themes. */
function hasOwnColors({ theme }: Settings): boolean {
  return theme.some(({ token, color }) => colorMistake(token, color) === null)
}

/** Where the picker is on a screen: the box, and the rows of its list. */
interface Place {
  readonly box: Rect
  readonly list: Rect
}

/** The place of the picker: at the bottom right, inside the border of the panel that is there. */
export function placeOf(screen: Rect, settings: Settings): Place {
  // A third of the screen at most. The two lines at the bottom stay visible: they have the keys.
  const rows = Math.min(themeNames.length, Math.max(4, Math.floor(screen.rows / 3)))
  const height = rows + frameRows + (hasOwnColors(settings) ? 1 : 0)
  const inner = gutter + nameColumns + 2 + sampleColumns
  const width = Math.min(inner + frameColumns, screen.columns - 4)
  const x = screen.x + screen.columns - width - 2
  const y = Math.max(screen.y, screen.y + screen.rows - 2 - 1 - height)
  return {
    box: { x, y, columns: width, rows: height },
    list: { x: x + 2, y: y + 1, columns: width - frameColumns, rows },
  }
}

/** Draws a few colours of a theme on its own background. */
function drawSample({ frame, rect }: Area, column: number, theme: Theme): void {
  const own: Area = { frame, theme, rect }
  let at = put(own, column, 0, sampleText)
  // The first series often has the colour of the focus.
  for (const fg of [theme.focus, ...theme.series.slice(1, sampleColors)]) {
    at = put(own, at, 0, `${sampleMark} `, { fg })
  }
}

/** Draws the picker over the panels. */
export function drawPicker(area: Area, { settings }: AppState, picker: ThemePicker): void {
  const { frame, theme, rect } = area
  const { before, list } = picker
  const place = placeOf(rect, settings)
  const { box } = place
  const inside = drawOverlay({ frame, theme, rect: box }, "Theme")
  const drawRow = (row: RowArea) => {
    const { item, index } = row
    // Marks too, so that nothing depends on colours.
    put(row, 0, 0, index === list.visible[list.cursor] ? "›" : " ")
    put(row, 2, 0, item.id === before ? "●" : " ")
    putLabel(row, gutter, nameColumns)
    const name = themeNames.find((one) => one === item.id) ?? before
    drawSample(row, gutter + nameColumns + 2, themeOf(withThemeName(settings, name)).theme)
  }
  const drawn: Area = { frame, theme: overlayTheme(theme), rect: place.list }
  drawList(drawn, list, { focused: true, empty: "", drawRow })
  if (hasOwnColors(settings)) {
    put(inside, 0, place.list.rows, overridesNote, { fg: theme.muted, bg: theme.overlay })
  }
  const { length } = list.visible
  if (list.rows < length) {
    const position = ` ${list.offset + 1}-${list.offset + list.rows} of ${length} `
    const column = box.columns - 2 - widthOf(position)
    const style = { fg: theme.muted, bg: theme.overlay }
    put({ frame, theme, rect: box }, column, box.rows - 1, position, style)
  }
}
