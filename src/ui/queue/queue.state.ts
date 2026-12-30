import { ChangeQueue } from "./model.ts"

/** The changes that wait to be applied, in every table. */
export type QueueState = ChangeQueue

/** The queue before anything is changed. */
export function createQueueState(): QueueState {
  return new ChangeQueue()
}
