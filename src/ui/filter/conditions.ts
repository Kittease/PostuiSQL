// The conditions that can be built on a column without writing SQL: the operators its type has, and
// how the values that are typed are read.
import type { Field, TypeDefinition, Value } from "../../core/index.ts"
import { type Codec, createTypeRegistry, InvalidValueError } from "../../pg/types/index.ts"
import {
  addCondition,
  type ColumnCondition,
  type Condition,
  type FilterOperator,
  removeCondition,
  replaceCondition,
} from "../../sql/rewrite.ts"
import { unorderedTypes } from "./filter.ts"

/** A column that a condition can be about. */
export interface FilterColumn {
  readonly name: string
  /** Null for a column that is in a condition but not in the rows: its type is not known. */
  readonly typeOid: number | null
  readonly codec: Codec
  /** The labels of an enum, or an empty list. */
  readonly labels: readonly string[]
  /** Those that its type has, the most useful first. */
  readonly operators: readonly FilterOperator[]
}

/** "char", name, text, char and varchar: the types that LIKE takes. */
const stringTypes: ReadonlySet<number> = new Set([18, 19, 25, 1042, 1043])
const textType = 25

/** xid, which has no order, then cid and line, which do not have `<>` either. */
const equalityTypes: ReadonlyMap<number, readonly FilterOperator[]> = new Map([
  [28, ["=", "<>", "IN"]],
  [29, ["=", "IN"]],
  [628, ["=", "IN"]],
])

const nullChecks: readonly FilterOperator[] = ["IS NULL", "IS NOT NULL"]
const equalities: readonly FilterOperator[] = ["=", "<>"]
const orders: readonly FilterOperator[] = ["<", "<=", ">", ">="]
const patterns: readonly FilterOperator[] = ["LIKE", "ILIKE"]

function operatorsOf(typeOid: number, codec: Codec): readonly FilterOperator[] {
  if (unorderedTypes.has(typeOid)) {
    return nullChecks
  }
  if (codec.kind === "boolean") {
    return [...equalities, ...nullChecks]
  }
  const known = equalityTypes.get(typeOid)
  if (known !== undefined) {
    return [...known, ...nullChecks]
  }
  // An extension type has another OID in each database.
  const isString = stringTypes.has(typeOid) || /^(?:.*\.)?citext$/.test(codec.typeName)
  return [...equalities, ...orders, ...(isString ? patterns : []), "IN", ...nullChecks]
}

/**
 * The columns of a result that conditions can name. Those that share a name are left out: the
 * server could not tell which one is meant.
 *
 * @param types those of the connection.
 */
export function filterColumns(
  fields: readonly Field[],
  types: readonly TypeDefinition[],
): readonly FilterColumn[] {
  const registry = createTypeRegistry(types)
  const uses = new Map<string, number>()
  for (const { name } of fields) {
    uses.set(name, (uses.get(name) ?? 0) + 1)
  }
  return fields
    .filter(({ name }) => uses.get(name) === 1)
    .map(({ name, typeOid }): FilterColumn => {
      const codec = registry.codec(typeOid)
      const definition = types.find(({ oid }) => oid === typeOid)
      const labels = definition?.kind === "enum" ? definition.labels : []
      return { name, typeOid, codec, labels, operators: operatorsOf(typeOid, codec) }
    })
}

/** A column that the rows do not have. Every operator is offered, and the server checks the rest. */
export function unknownColumn(name: string): FilterColumn {
  const operators: readonly FilterOperator[] = [
    ...equalities,
    ...orders,
    ...patterns,
    "IN",
    ...nullChecks,
  ]
  const codec = createTypeRegistry().codec(textType)
  return { name, typeOid: null, codec, labels: [], operators }
}

/** Whether an operator is followed by a value. */
export function takesValue(operator: string): boolean {
  return operator !== "IS NULL" && operator !== "IS NOT NULL"
}

/** Whether an empty text is not a value for that operator. For text, `= ''` means something. */
export function needsText({ codec }: FilterColumn, operator: string): boolean {
  return takesValue(operator) && (operator === "IN" || codec.kind !== "text")
}

/** What the values of `IN` are separated by, and what is around those that hold one. */
const listHelp =
  'Separate the values with commas, as in a, b. A value with a comma or a quote is "a, b".'

/** Reads the values of `IN` as they are typed, or gives null when it is not clear what they are. */
export function parseValues(text: string): readonly string[] | null {
  const values: string[] = []
  let rest = text.trim()
  for (;;) {
    const quoted = /^"((?:[^"]|"")*)"\s*/.exec(rest)
    const bare = quoted === null ? /^[^",]+/.exec(rest) : null
    const value = quoted === null ? (bare?.[0] ?? "").trim() : (quoted[1] ?? "")
    if (quoted === null && value === "") {
      return null
    }
    values.push(quoted === null ? value : value.replaceAll('""', '"'))
    rest = rest.slice((quoted?.[0] ?? bare?.[0] ?? "").length)
    if (rest === "") {
      return values
    }
    if (!rest.startsWith(",")) {
      return null
    }
    rest = rest.slice(1).trimStart()
  }
}

/** Writes values as `parseValues` reads them. */
export function formatValues(values: readonly string[]): string {
  return values
    .map((value) =>
      value === "" || value !== value.trim() || /[",]/.test(value)
        ? `"${value.replaceAll('"', '""')}"`
        : value,
    )
    .join(", ")
}

/** The values typed for an operator, as the server takes them. Throws an `InvalidValueError`. */
function readValues(column: FilterColumn, operator: FilterOperator, text: string): Value[] {
  const { codec } = column
  if (!takesValue(operator)) {
    return []
  }
  if (operator === "IN") {
    const values = parseValues(text)
    if (values === null) {
      throw new InvalidValueError(codec.typeName, listHelp)
    }
    return values.map((value): Value => codec.encode(value))
  }
  const backslashes = /\\*$/.exec(text)?.[0].length ?? 0
  if (patterns.includes(operator) && backslashes % 2 === 1) {
    throw new InvalidValueError(
      codec.typeName,
      "A pattern cannot end with one backslash. Write two to look for a backslash.",
    )
  }
  return [codec.encode(text)]
}

/** Says why a text is not what the operator takes for that column, or gives null. */
export function valueProblem(column: FilterColumn, operator: string, text: string): string | null {
  const known = column.operators.find((one) => one === operator)
  if (known === undefined) {
    return null
  }
  try {
    readValues(column, known, text)
    return null
  } catch (error) {
    if (error instanceof InvalidValueError) {
      return error.message
    }
    throw error
  }
}

/** The condition for what was typed, which `valueProblem` has accepted. */
export function buildCondition(
  column: FilterColumn,
  operator: FilterOperator,
  text: string,
): ColumnCondition {
  const { name, typeOid } = column
  const values = readValues(column, operator, text)
  return typeOid === null
    ? { kind: "column", column: name, operator, values }
    : { kind: "column", column: name, operator, values, typeOid }
}

/** The text to type for the value of a condition: the opposite of `buildCondition`. */
export function valueText({ codec }: FilterColumn, condition: ColumnCondition): string {
  const values = condition.values.map((value) => value ?? "")
  if (condition.operator === "IN") {
    return formatValues(values)
  }
  const value = values.at(0) ?? ""
  if (codec.kind !== "boolean" || value === "") {
    return value
  }
  // Written as any of the words that the server takes.
  try {
    return codec.encode(value) === "t" ? "true" : "false"
  } catch {
    return value
  }
}

/** A condition while the list is changed. */
export interface DraftCondition {
  readonly condition: Condition
  /** Its index in the statement, or null for a new one. */
  readonly origin: number | null
  /** Whether it is no longer the one of the statement. */
  readonly edited: boolean
}

/**
 * Makes the conditions of a statement those of the list. The text of the ones that did not change
 * stays as it is.
 *
 * @param count how many conditions the statement has.
 */
export function withConditions(
  sql: string,
  count: number,
  drafts: readonly DraftCondition[],
): string {
  let next = sql
  // The new ones first: they go after the others, whose indexes stay the same, and a wrapped query
  // is not unwrapped in between.
  for (const { condition, origin } of drafts) {
    if (origin === null) {
      next = addCondition(next, condition)
    }
  }
  // From the last to the first, since one of them can become several.
  for (let index = count - 1; index >= 0; index--) {
    const draft = drafts.find(({ origin }) => origin === index)
    if (draft === undefined) {
      next = removeCondition(next, index)
    } else if (draft.edited) {
      next = replaceCondition(next, index, draft.condition)
    }
  }
  return next
}
