import { panels } from "../../generated/panels.ts"
import type { AppState, PanelId } from "../state.ts"

/** Every panel: those of the files named `<name>.panel.ts`. */
export { panels }

/** How many rows the content of a panel would fill, or 0 when it does not say. */
export function contentRowsOf(state: AppState, id: PanelId): number {
  return panels.find((panel) => panel.id === id)?.contentRows?.(state) ?? 0
}
