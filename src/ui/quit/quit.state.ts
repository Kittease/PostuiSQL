/** Quitting closes every connection. */
export const shared = true

/** What the user answered about what quitting loses. */
export interface QuitState {
  /** Whether it was all given up, while `quit` asks the guards again. */
  isAgreed: boolean
}

/** Nothing has been asked. */
export function createQuitState(): QuitState {
  return { isAgreed: false }
}
