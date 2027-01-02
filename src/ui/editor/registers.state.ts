import { Registers } from "./registers.ts"

/** A text yanked on a connection can be put in an editor of another one. */
export const shared = true

/** What was yanked and deleted in the editors, for as long as the app is open. */
export type RegistersState = Registers

/** Every register is empty when the app starts. */
export function createRegistersState(): RegistersState {
  return new Registers()
}
