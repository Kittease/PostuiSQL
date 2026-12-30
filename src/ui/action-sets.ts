import { busyActions } from "./busy.ts"
import { dialogActions } from "./components/dialog-actions.ts"
import { editorActions } from "./editor/actions.ts"
import { externalEditorActions } from "./editor/external.ts"
import { gridActions } from "./grid/actions.ts"
import { helpActions } from "./help.ts"
import { listActions } from "./list-actions.ts"
import { notificationActions } from "./notifications.ts"
import type { ActionSet } from "./panel.ts"
import { shellActions } from "./shell-actions.ts"

/** Every set of actions. Within a context, the help and the hints follow this order. */
export const actionSets: readonly ActionSet[] = [
  shellActions,
  notificationActions,
  listActions,
  dialogActions,
  editorActions,
  externalEditorActions,
  gridActions,
  busyActions,
  helpActions,
]
