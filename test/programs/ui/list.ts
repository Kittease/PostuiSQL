// A list in a panel with its search, and a tree.
import { createTestApp } from "tui"
import {
  createList,
  fold,
  type ListItem,
  moveCursor,
  setItems,
  startSearch,
  toggleFold,
  typePattern,
} from "../../../src/ui/components/list.ts"
import { drawLabel, drawList } from "../../../src/ui/components/list-view.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = ["Nothing in this list matches", "▸ public"]

export async function run(): Promise<void> {
  const ui = openUiTest()
  await ui.settle()
  for (const keys of ["g 1", "2 j", "/", "r o d backspace", "enter", "n", "/ z", "enter", "g g"]) {
    ui.press(...keys.split(" "))
    console.log(keys, ui.screen(), JSON.stringify(ui.terminal.cell(4, 3)))
  }

  const tree = createList(["audit"])
  const items = ["audit", "public"].flatMap((schema): ListItem[] => [
    { id: schema, label: schema, kind: "branch", depth: 0 },
    { id: `${schema}.événements`, label: "événements 漢字", kind: "item", depth: 1 },
  ])
  setItems(tree, [{ id: "title", label: "Schemas", kind: "header", depth: 0 }, ...items])
  const treeScreen = createTestApp({
    columns: 16,
    rows: 5,
    view: (frame) => {
      const look = { focused: true, empty: "Nothing", drawRow: drawLabel }
      drawList({ frame, theme: ui.app.state.theme, rect: frame.rect }, tree, look)
    },
  })
  for (const change of [
    () => toggleFold(tree),
    () => moveCursor(tree, 3),
    () => fold(tree),
    () => startSearch(tree),
    () => typePattern(tree, "漢"),
    () => typePattern(tree, "x"),
  ]) {
    change()
    treeScreen.frame.redraw()
    console.log(treeScreen.screen().join("\n"), tree.cursor, tree.offset)
  }
}
