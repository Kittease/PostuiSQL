// The messages of the session, to read one again once it has left the status line. They are kept in
// memory only: nothing writes them in a file.
import type { Clock } from "../../core/index.ts"
import type { Notification } from "../state.ts"

/** A message that was shown. */
export interface LoggedMessage {
  /** When, in milliseconds since 1970, or null when the interface was not open yet. */
  readonly at: number | null
  readonly message: string
  readonly level: Notification["level"]
}

/** How many messages are kept: the oldest ones go first. */
export const mostMessages = 200

/** The last messages, the newest one last. */
export class MessageLog {
  #clock: Clock | null = null
  #messages: readonly LoggedMessage[] = []

  get messages(): readonly LoggedMessage[] {
    return this.#messages
  }

  /** Gives the clock that dates the messages. Those that came before it get the time it is now. */
  start(clock: Clock): void {
    this.#clock = clock
    const now = clock.now()
    this.#messages = this.#messages.map(({ at, message, level }) => ({
      at: at ?? now,
      message,
      level,
    }))
  }

  /** Adds a message. It must not hold a password, as any message shown to the user. */
  add(message: string, level: Notification["level"]): void {
    const added: LoggedMessage = { at: this.#clock?.now() ?? null, message, level }
    this.#messages = [...this.#messages, added].slice(-mostMessages)
  }
}
