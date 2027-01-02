// What can be said about the rows of a file before they are sent: which column of the table each of
// their values is for, and which values the table cannot take.
import type { Column, EnumType, Relation } from "../core/catalog.ts"
import { type Codec, InvalidValueError } from "../core/codec.ts"
import type { Engine } from "../core/engine.ts"
import { RefusedError } from "../core/errors.ts"
import type { Row, Value } from "../core/result.ts"
import type { TypeDefinition } from "../core/type-definition.ts"

/** A column of a file whose values go to a column of the table. */
export interface MatchedColumn {
  /** The place of its values in the rows of the file, from 0. */
  readonly position: number
  readonly column: Column
}

/** How the columns of a file and those of a table correspond. */
export interface HeaderMatch {
  /** In the order of the file. */
  readonly matched: readonly MatchedColumn[]
  /** The headers that are no column of the table. */
  readonly unknown: readonly string[]
  /** The headers of columns that the server computes, so that nothing can be written there. */
  readonly computed: readonly string[]
  /** The columns that are not in the file although they need a value. Only a trigger can give it. */
  readonly missing: readonly string[]
}

/**
 * Finds the column each header names. The case and the spaces around do not matter, unless several
 * columns only differ by them. Throws a `RefusedError` when two headers name the same column, and
 * when none names any.
 */
export function matchHeader(header: Row, relation: Relation): HeaderMatch {
  const { name: table, columns } = relation
  const matched: MatchedColumn[] = []
  const unknown: string[] = []
  const computed: string[] = []
  const named = new Set<string>()
  for (const [position, text] of header.entries()) {
    const column = columnNamed(text ?? "", columns)
    if (column === undefined) {
      unknown.push(text === null || text.trim() === "" ? `column ${position + 1}, unnamed` : text)
      continue
    }
    if (named.has(column.name)) {
      throw new RefusedError(
        `The file has the column ${column.name} twice. Remove one of them, then try again.`,
      )
    }
    named.add(column.name)
    if (column.generated) {
      computed.push(column.name)
    } else {
      matched.push({ position, column })
    }
  }
  if (matched.length === 0) {
    throw new RefusedError(
      `No column of the file can be written to ${table}. Its first line must have the names of the columns, separated by commas.`,
    )
  }
  const missing = columns
    .filter(
      ({ name, nullable, defaultValue, identity, generated }) =>
        !nullable && defaultValue === null && identity === null && !generated && !named.has(name),
    )
    .map(({ name }) => name)
  return { matched, unknown, computed, missing }
}

function columnNamed(header: string, columns: readonly Column[]): Column | undefined {
  const exact = columns.find(({ name }) => name === header)
  if (exact !== undefined) {
    return exact
  }
  const wanted = header.trim().toLowerCase()
  const close = columns.filter(({ name }) => name.trim().toLowerCase() === wanted)
  return close.length === 1 ? close.at(0) : undefined
}

/** Finds the first row that has not as many values as the header. Returns its index, or -1. */
export function findUnevenRow(header: Row, rows: readonly Row[]): number {
  return rows.findIndex((row) => row.length !== header.length)
}

/** What to say of a value that is NULL, for a column that refuses it. */
export const needsValue =
  'It is empty, which means NULL, and it needs a value. "" is an empty text.'

/** Says what is wrong with a value in a sentence, or null when nothing is known to be. */
export type CellCheck = (value: Value) => string | null

/**
 * The checks of some columns, in the same order: the type, the length, the precision and NULL. What
 * only the server knows, such as keys and constraints, is left to it.
 *
 * @param types those of the connection.
 * @param engine that of the connection.
 * @param enums the enums whose labels to check. The labels of the others are left to the server.
 */
export function cellChecks(
  columns: readonly Column[],
  types: readonly TypeDefinition[],
  engine: Engine,
  enums: readonly EnumType[] = [],
): readonly CellCheck[] {
  return cellEncoders(columns, types, engine, enums).map((encode) => (value: Value) => {
    try {
      encode(value)
      return null
    } catch (error) {
      if (error instanceof InvalidValueError) {
        return error.message
      }
      throw error
    }
  })
}

/**
 * Writes a value as its column takes it. Throws an `InvalidValueError` that says what is wrong in a
 * sentence, for what a `CellCheck` refuses.
 */
export type CellEncoder = (value: Value) => Value

/** What writes the values of some columns, in the same order. The parameters are as `cellChecks`. */
export function cellEncoders(
  columns: readonly Column[],
  types: readonly TypeDefinition[],
  engine: Engine,
  enums: readonly EnumType[] = [],
): readonly CellEncoder[] {
  // The last definition of a type is the one that counts.
  const definitions: TypeDefinition[] = [...types]
  for (const { kind, oid, name, arrayOid } of types) {
    // Labels can have been added since the connection opened.
    if (kind === "enum") {
      definitions.push({ kind: "other", oid, name, arrayOid, delimiter: "," })
    }
  }
  for (const { oid, name, labels } of enums) {
    definitions.push({ kind: "enum", oid, name, arrayOid: 0, labels })
  }
  const registry = engine.types(definitions)
  const { enforcesSizes } = engine.capabilities
  return columns.map((column) => {
    const codec = registry.codec(column.typeOid)
    return (value: Value) => encoded(value, column, codec, enforcesSizes)
  })
}

function encoded(value: Value, column: Column, codec: Codec, enforcesSizes: boolean): Value {
  if (value === null) {
    if (!column.nullable) {
      throw new InvalidValueError(column.typeName, needsValue)
    }
    return null
  }
  const text = codec.encode(value)
  const problem = enforcesSizes ? sizeProblem(text, column.typeName) : null
  if (problem !== null) {
    throw new InvalidValueError(column.typeName, problem)
  }
  return text
}

/** Checks what the server refuses without naming the column: a text or a number that is too long. */
function sizeProblem(text: string, typeName: string): string | null {
  const length = /^(?:character(?: varying)?|(?:var)?char)\((\d+)\)$/.exec(typeName)
  if (length !== null) {
    const limit = Number(length[1])
    // The server cuts the spaces at the end.
    const size = [...text].length
    return size > limit && [...text.trimEnd()].length > limit
      ? `It has ${size} characters, and ${typeName} takes ${limit} at most.`
      : null
  }
  const precision = /^(?:numeric|decimal)\((\d+),(\d+)\)$/.exec(typeName)
  if (precision !== null) {
    const scale = Number(precision[2])
    const digits = Number(precision[1]) - scale
    return digits >= 0 && wholeDigits(text, scale) > digits
      ? `It is too large for ${typeName}, which takes ${digits} digits before the decimal point.`
      : null
  }
  return null
}

/**
 * The digits before the point once the number is rounded to that many decimals. 0 when the number
 * is not in plain digits: the server then decides.
 */
function wholeDigits(text: string, scale: number): number {
  const match = /^-?(\d+)(?:\.(\d*))?$/.exec(text)
  if (match === null) {
    return 0
  }
  const whole = (match[1] ?? "").replace(/^0+/, "")
  const decimals = (match[2] ?? "").padEnd(scale + 1, "0")
  const roundsUp =
    /^9*$/.test(whole + decimals.slice(0, scale)) && /^[5-9]/.test(decimals.slice(scale))
  return whole.length + (roundsUp ? 1 : 0)
}
