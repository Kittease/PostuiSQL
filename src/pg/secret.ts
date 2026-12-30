/**
 * A password that cannot be printed by accident. String conversion, JSON and `util.inspect`
 * never show it, also when it sits inside another object: only `reveal` returns it.
 */
export class Secret {
  readonly #value: string

  constructor(value: string) {
    this.#value = value
  }

  /** The password itself. Call this only where it is sent or stored in the OS keychain. */
  reveal(): string {
    return this.#value
  }

  toString(): string {
    return "********"
  }

  toJSON(): string {
    return "********"
  }
}
