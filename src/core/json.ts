/** The members of an object of JSON, in the order of its text. */
export type JsonObject = ReadonlyMap<string, unknown>

/**
 * The members of a value that `JSON.parse` gave, or null when it is not an object.
 *
 * They are in a map because of the size of the native binary: for `value[name]` on a value of unknown
 * type, scriptc 0.6.0 adds a way to read each member of each class of the program: 0.93 MB of 23.7.
 */
export function jsonObjectOf(value: unknown): JsonObject | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? new Map<string, unknown>(Object.entries(value))
    : null
}
