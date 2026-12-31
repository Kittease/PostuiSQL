import type { RowScroll } from "../detail/scroll.ts"
import { MessageLog } from "./log.ts"

/** The messages of the session. */
export interface MessagesState {
  readonly log: MessageLog
  /** Those that were there when their list was opened, or null while it is closed. */
  opened: RowScroll | null
}

/** Nothing was said when the app starts. */
export function createMessagesState(): MessagesState {
  return { log: new MessageLog(), opened: null }
}
