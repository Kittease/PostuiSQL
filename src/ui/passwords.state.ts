/** Two connections never ask the same question. */
export const shared = true

/** What the user answered about keeping passwords, until the interface closes. */
export interface PasswordsState {
  /** The profiles whose password the user chose not to save, by scope and name. */
  readonly declined: Set<string>
  /** Whether the user was told that there is no keychain. */
  keychainReported: boolean
}

/** The answers before any question. */
export function createPasswordsState(): PasswordsState {
  return { declined: new Set<string>(), keychainReported: false }
}
