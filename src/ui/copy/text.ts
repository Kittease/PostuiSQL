// Copies a text that is not in the grid, such as a statement of the history.
import { visible } from "../../core/index.ts"
import { notify } from "../actions.ts"
import type { App } from "../panel.ts"

/**
 * Gives a text to the clipboard of the system, and says so.
 *
 * @param what names the text: `statement`.
 * @param note what to add once it is copied.
 */
export async function copyText(app: App, what: string, text: string, note = ""): Promise<void> {
  const { state, services } = app
  try {
    await services.clipboard.write(text)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`The ${what} was not copied. The system clipboard failed: ${visible(reason)}`)
  }
  notify(state, `Copied the ${what}${note}.`, "success")
}
