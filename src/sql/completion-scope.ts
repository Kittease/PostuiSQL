// Finds which relations a place in a statement can use. This is a heuristic for completion, made
// for text that is being typed: it looks for clauses and never fails on what it cannot read.
import type { CatalogSnapshot, Dialect, Relation } from "../core/index.ts"
import { closingQuote, isCommentMark, type Token } from "./tokenizer.ts"

/** A token that is not a space or a comment, or everything between two parentheses. */
export interface Item {
  /** The keyword in lower case or the symbol. Empty for names, values and groups. */
  readonly word: string
  /**
   * What it names, or null when it cannot be a name. It is in lower case, unless it is quoted and
   * the dialect takes the case of names into account.
   */
  readonly name: string | null
  readonly group: Frame | null
}

/** The items of a statement, or of a part between parentheses. */
export interface Frame {
  readonly items: Item[]
  readonly parent: Frame | null
  /** Where the group is in the items of the parent. */
  readonly index: number
}

/** The position before `frame.items[at]`. */
export interface Place {
  readonly frame: Frame
  readonly at: number
}

/** A column that a source gives. */
export interface SourceColumn {
  readonly name: string
  /** Empty when it is not known. */
  readonly typeName: string
  readonly generated: boolean
}

/** Something columns can be read from: an item of `FROM`, or the target of a change. */
export interface Source {
  /** The name that qualifies its columns, or null when it has none. */
  readonly name: string | null
  /** What it stands for, such as `audit.events`. */
  readonly origin: string
  readonly columns: readonly SourceColumn[]
  /** True when its columns are only reachable through its name, as those of `excluded`. */
  readonly qualifiedOnly: boolean
}

/** A query named by `WITH`. */
export interface NamedQuery {
  readonly name: string
  readonly columnNames: readonly string[]
  readonly body: Frame
}

/** How many queries inside queries are read. It also stops a recursive one. */
const maxDepth = 6

const setOperators: ReadonlySet<string> = new Set(["union", "intersect", "except"])

const clauses: ReadonlySet<string> = new Set([
  "select",
  "from",
  "join",
  "on",
  "using",
  "where",
  "group",
  "having",
  "window",
  "order",
  "limit",
  "offset",
  "fetch",
  "into",
  "values",
  "conflict",
  "returning",
  "update",
  "set",
  "table",
  "view",
  "truncate",
  "references",
])

/** The clauses that can hold several relations separated by commas. */
const relationLists: ReadonlySet<string> = new Set([
  "from",
  "join",
  "on",
  "using",
  "table",
  "view",
  "truncate",
])

/** The words that make `UPDATE` something else than the start of a statement. */
const beforeOtherUpdates: ReadonlySet<string> = new Set([
  "for",
  "key",
  "do",
  "then",
  "on",
  "or",
  "before",
  "after",
  "of",
  ",",
  "grant",
  "revoke",
])

/** The quote that a quoted identifier starts with, after its prefix if it has one. */
export function openingQuote(text: string, { lexical }: Dialect): string {
  const { quotedNameStart } = lexical
  quotedNameStart.lastIndex = 0
  return quotedNameStart.test(text) ? text.charAt(quotedNameStart.lastIndex - 1) : ""
}

/** Returns the name that a quoted identifier stands for, even when it is not closed. */
export function unquote(text: string, dialect: Dialect): string {
  const quote = openingQuote(text, dialect)
  if (quote === "") return text
  const inner = text.slice(text.indexOf(quote) + 1)
  const closing = closingQuote(quote)
  if (closing !== quote) return inner.endsWith(closing) ? inner.slice(0, -1) : inner
  // In an unclosed name the last quote, if any, is half of a doubled one.
  let end = inner.length
  while (end > 0 && inner[end - 1] === quote) end -= 1
  const isClosed = (inner.length - end) % 2 === 1
  return (isClosed ? inner.slice(0, -1) : inner).replaceAll(quote + quote, quote)
}

/** What the names that the dialect takes for the same one have in common. */
export function nameKey(name: string, { ignoresNameCase }: Dialect): string {
  return ignoresNameCase ? name.toLowerCase() : name
}

function itemOf(token: Token, dialect: Dialect): Item | null {
  const lower = token.text.toLowerCase()
  switch (token.kind) {
    case "whitespace":
    case "line-comment":
    case "block-comment":
      return null
    case "keyword":
      return { word: lower, name: dialect.words.isReserved(lower) ? null : lower, group: null }
    case "identifier":
      return { word: "", name: lower, group: null }
    case "quoted-identifier":
      return { word: "", name: nameKey(unquote(token.text, dialect), dialect), group: null }
    case "punctuation":
      return isCommentMark(token) ? null : { word: token.text, name: null, group: null }
    case "operator":
    case "delimiter":
    case "unknown":
      return { word: token.text, name: null, group: null }
    default:
      return { word: "", name: null, group: null }
  }
}

/** Reads a statement around the cursor. The word being typed belongs to neither part. */
export function readPlace(
  before: readonly Token[],
  after: readonly Token[],
  dialect: Dialect,
): Place {
  let frame: Frame = { items: [], parent: null, index: 0 }

  function read(tokens: readonly Token[]): void {
    for (const token of tokens) {
      if (token.text === "(") {
        const group: Frame = { items: [], parent: frame, index: frame.items.length }
        frame.items.push({ word: "", name: null, group })
        frame = group
      } else if (token.text === ")") {
        if (frame.parent) frame = frame.parent
      } else {
        const item = itemOf(token, dialect)
        // `SELECT STRAIGHT_JOIN a FROM b` only gives an order to the server.
        const joins = item?.word === "straight_join" && has(frame, "from", "update")
        if (item) frame.items.push(joins ? { word: "join", name: null, group: null } : item)
      }
    }
  }

  read(before)
  const place = { frame, at: frame.items.length }
  read(after)
  return place
}

/** Returns the keyword or symbol at an index, or an empty text. */
export function wordAt(frame: Frame, index: number): string {
  return frame.items[index]?.word ?? ""
}

function has(frame: Frame, ...words: string[]): boolean {
  return frame.items.some((item) => words.includes(item.word))
}

/** Returns the clause that starts at an index, or an empty text when none does. */
function clauseStarting(frame: Frame, index: number): string {
  const word = wordAt(frame, index)
  if (!clauses.has(word)) return ""
  const previous = wordAt(frame, index - 1)
  switch (word) {
    case "from": {
      // `a IS DISTINCT FROM b`, `extract(year FROM a)`
      const compares = previous === "distinct" && /^(?:is|not)$/.test(wordAt(frame, index - 2))
      const isArgument = frame.parent !== null && !has(frame, "select", "delete", "update")
      return compares || isArgument ? "" : word
    }
    case "on":
      return previous === "distinct" ? "" : word
    case "update":
      return beforeOtherUpdates.has(previous) ? "" : word
    case "table":
    case "view":
      // What is being created is not there yet.
      return wordAt(frame, 0) === "create" ? "" : word
    default:
      return word
  }
}

/** Tells whether the item at an index is a word that a relation follows. */
function introducesRelation(frame: Frame, index: number): boolean {
  switch (clauseStarting(frame, index)) {
    case "from":
    case "join":
    case "into":
    case "update":
    case "table":
    case "view":
    case "truncate":
    case "references":
      return true
    case "using": {
      // `DELETE FROM a USING b`, not `JOIN b USING (id)` nor `CREATE INDEX ... USING gin`.
      const before = frame.items.slice(0, index).map((item) => item.word)
      return (before.includes("delete") || before.includes("merge")) && !before.includes("join")
    }
    default:
      return false
  }
}

/** The part of a frame, from `start` to `end`, whose clauses belong together. */
interface Segment {
  readonly start: number
  readonly end: number
}

/** Tells whether a new `SELECT`, or what follows the query of an `INSERT`, starts at an index. */
function startsSegment(frame: Frame, index: number, inserts: boolean): boolean {
  const word = wordAt(frame, index)
  if (word === "select" || setOperators.has(word)) return true
  return inserts && (word === "conflict" || word === "returning")
}

function segmentAt({ frame, at }: Place): Segment {
  const inserts = has(frame, "insert")
  let start = at - 1
  while (start > 0 && !startsSegment(frame, start, inserts)) start -= 1
  let end = at
  while (end < frame.items.length && !startsSegment(frame, end, inserts)) end += 1
  return { start: Math.max(start, 0), end }
}

/** Returns the clause a place is in, whatever the parentheses, or an empty text. */
export function clauseAt(place: Place): string {
  const { frame, at } = place
  const { start } = segmentAt(place)
  for (let index = at - 1; index >= start; index -= 1) {
    const clause = clauseStarting(frame, index)
    if (clause !== "") return clause
  }
  return frame.parent ? clauseAt({ frame: frame.parent, at: frame.index }) : ""
}

/** Tells whether the name of a relation is expected at a place. */
export function expectsRelation(place: Place): boolean {
  const { frame, at } = place
  const previous = wordAt(frame, at - 1)
  if (previous === "only" || previous === "lateral") return expectsRelation({ frame, at: at - 1 })
  if (previous === "exists" && wordAt(frame, at - 2) === "if") {
    return expectsRelation({ frame, at: at - 2 })
  }
  if (previous !== ",") return introducesRelation(frame, at - 1)
  const { start } = segmentAt(place)
  for (let index = at - 1; index >= start; index -= 1) {
    const clause = clauseStarting(frame, index)
    if (clause !== "") return relationLists.has(clause)
  }
  return false
}

/** Finds relations by the names a statement gives them. */
export class Names {
  private readonly catalog: CatalogSnapshot | null
  /** The schema that a bare relation name leads to. */
  private readonly schemas = new Map<string, string>()
  private readonly relations = new Map<string, Relation>()
  private readonly dialect: Dialect

  constructor(catalog: CatalogSnapshot | null, dialect: Dialect) {
    this.catalog = catalog
    this.dialect = dialect
    const { searchedFirst } = dialect
    if (!catalog) return
    const { searchPath } = catalog
    const path = [...searchedFirst.filter((schema) => !searchPath.includes(schema)), ...searchPath]
    const ranks = new Map(path.map((schema, rank) => [schema, rank]))
    for (const relation of catalog.relations) {
      const name = this.key(relation.name)
      this.relations.set(JSON.stringify([this.key(relation.schema), name]), relation)
      const rank = ranks.get(relation.schema)
      if (rank === undefined) continue
      const current = ranks.get(this.schemas.get(name) ?? "")
      if (current === undefined || rank < current) this.schemas.set(name, relation.schema)
    }
  }

  /** The `nameKey` of a name, in the dialect of the statement. */
  key(name: string): string {
    return nameKey(name, this.dialect)
  }

  /** Every relation of the catalog. */
  all(): readonly Relation[] {
    return this.catalog?.relations ?? []
  }

  /** Tells whether the relation can be named without its schema. */
  isVisible(relation: Relation): boolean {
    return this.schemas.get(this.key(relation.name)) === relation.schema
  }

  /** Finds `name`, `schema.name` or `database.schema.name`. */
  find(path: readonly string[]): Relation | null {
    const name = this.key(path.at(-1) ?? "")
    const schema = path.at(-2) ?? this.schemas.get(name)
    if (schema === undefined) return null
    return this.relations.get(JSON.stringify([this.key(schema), name])) ?? null
  }

  /**
   * Every relation that the name can be of. Two of them can differ by their case only, as `orders` and
   * `Orders` on some servers: `find` gives one of them, and only the server knows which is meant.
   */
  candidates(path: readonly string[]): readonly Relation[] {
    const found = this.find(path)
    if (found === null || !this.dialect.ignoresNameCase) {
      return found === null ? [] : [found]
    }
    const schema = this.key(found.schema)
    const name = this.key(found.name)
    return this.all().filter(
      (one) => this.key(one.name) === name && this.key(one.schema) === schema,
    )
  }
}

/** Describes a relation of the catalog as a source. */
export function sourceOf(relation: Relation, name: string | null = relation.name): Source {
  const origin = `${relation.schema}.${relation.name}`
  // Copied explicitly: the native build copies an object that changes type, Node does not.
  const columns = relation.columns.map((column) => ({
    name: column.name,
    typeName: column.typeName,
    generated: column.generated,
  }))
  return { name, origin, columns, qualifiedOnly: false }
}

/** Reads the queries that `WITH` names in a frame. */
function namedQueriesOf(frame: Frame): NamedQuery[] {
  const queries: NamedQuery[] = []
  let at = frame.items.findIndex((item) => item.word === "with") + 1
  if (at === 0) return queries
  if (wordAt(frame, at) === "recursive") at += 1
  while (true) {
    const name = frame.items[at]?.name ?? null
    at += 1
    const list = frame.items[at]?.group
    if (list) at += 1
    if (name === null || wordAt(frame, at) !== "as") return queries
    at += 1
    while (/^(?:not|materialized)$/.test(wordAt(frame, at))) at += 1
    const body = frame.items[at]?.group
    if (!body) return queries
    queries.push({ name, columnNames: list ? namesIn(list) : [], body })
    if (wordAt(frame, at + 1) !== ",") return queries
    at += 2
  }
}

/** Returns the names of the queries of `WITH` that a place can use, the nearest first. */
export function namedQueriesAt({ frame }: Place): string[] {
  const names = namedQueriesOf(frame).map((query) => query.name)
  return frame.parent
    ? [...names, ...namedQueriesAt({ frame: frame.parent, at: frame.index })]
    : names
}

function namesIn(frame: Frame): string[] {
  return frame.items.flatMap((item) => (item.name === null ? [] : [item.name]))
}

function renamed(columns: readonly SourceColumn[], names: readonly string[]): SourceColumn[] {
  const count = Math.max(columns.length, names.length)
  return Array.from({ length: count }, (_, index) => {
    const column = columns[index] ?? { name: "", typeName: "", generated: false }
    return { ...column, name: names[index] ?? column.name }
  })
}

/** Reads the source written at an index, just after `FROM`, `JOIN`, a comma or alike. */
function readSource(frame: Frame, index: number, names: Names, depth: number): Source | null {
  let at = index
  while (/^(?:only|lateral|if|exists)$/.test(wordAt(frame, at))) at += 1
  const first = frame.items[at]
  if (!first) return null
  const inFrom = /^(?:from|join|using|lateral|,)$/.test(wordAt(frame, at - 1))
  let source: Source
  if (first.group) {
    if (!inFrom) return null
    const columns = outputOf(first.group, names, depth + 1)
    source = { name: null, origin: "subquery", columns, qualifiedOnly: false }
  } else {
    // `INTO | VALUES (...)`: these two are never a relation in practice.
    if (first.name === null || first.word === "set" || first.word === "values") return null
    const path = [first.name]
    while (wordAt(frame, at + 1) === "." && (frame.items[at + 2]?.name ?? null) !== null) {
      path.push(frame.items[at + 2]?.name ?? "")
      at += 2
    }
    const name = path.at(-1) ?? null
    source = { name, origin: path.join("."), columns: [], qualifiedOnly: false }
    if (inFrom && frame.items[at + 1]?.group) {
      // A function: its columns are not known.
      at += 1
    } else {
      const query = path.length === 1 ? findNamedQuery(frame, first.name) : null
      const relation = query ? null : names.find(path)
      if (query) {
        const columns = renamed(outputOf(query.body, names, depth + 1), query.columnNames)
        source = { ...source, columns }
      } else if (relation) {
        source = sourceOf(relation)
      }
    }
  }
  at += 1
  if (wordAt(frame, at) === "*") at += 1
  const hasAs = wordAt(frame, at) === "as"
  if (hasAs) at += 1
  const alias = frame.items[at]
  if (!alias || alias.name === null || (!hasAs && alias.word !== "")) return source
  const list = inFrom ? frame.items[at + 1]?.group : null
  const columns = list ? renamed(source.columns, namesIn(list)) : source.columns
  return { ...source, name: alias.name, columns }
}

/** Finds the query that a name stands for in a frame, or in those around it. */
export function findNamedQuery(frame: Frame, name: string): NamedQuery | null {
  const found = namedQueriesOf(frame).find((query) => query.name === name)
  return found ?? (frame.parent ? findNamedQuery(frame.parent, name) : null)
}

/** Reads the sources of the segment a place is in, without those around the parentheses. */
function sourcesIn(place: Place, names: Names, depth: number): Source[] {
  if (depth > maxDepth) return []
  const { frame } = place
  const { start, end } = segmentAt(place)
  const first = wordAt(frame, start)
  if ((first === "conflict" || first === "returning") && has(frame, "insert")) {
    // They are about the table of the INSERT, not about the query before them.
    const into = frame.items.findIndex((item) => item.word === "into")
    const target = into === -1 ? null : readSource(frame, into + 1, names, depth)
    if (!target) return []
    const excluded = { ...target, name: "excluded", qualifiedOnly: true }
    return first === "conflict" ? [target, excluded] : [target]
  }
  const sources: Source[] = []
  let clause = ""
  for (let index = start; index < end; index += 1) {
    clause = clauseStarting(frame, index) || clause
    const inList = wordAt(frame, index) === "," && relationLists.has(clause)
    if (!inList && !introducesRelation(frame, index)) continue
    const source = readSource(frame, index + 1, names, depth)
    if (source) sources.push(source)
  }
  return sources
}

/**
 * Returns the sources a place can use, one list per query: its own first, then those around it
 * that it can refer to.
 */
export function sourcesAt(place: Place, names: Names): Source[][] {
  const levels = [sourcesIn(place, names, 0)]
  let { frame } = place
  while (frame.parent) {
    const around = { frame: frame.parent, at: frame.index }
    // A query in FROM does not see its neighbours, unless it is LATERAL.
    const isolated = expectsRelation(around) && wordAt(around.frame, around.at - 1) !== "lateral"
    if (!isolated) levels.push(sourcesIn(around, names, 0))
    frame = frame.parent
  }
  return levels
}

/** Guesses the columns a query returns. Those without a clear name are left out. */
function outputOf(frame: Frame, names: Names, depth: number): SourceColumn[] {
  if (depth > maxDepth) return []
  const changes = frame.items.some(
    ({ word }, index) =>
      word === "insert" || word === "delete" || clauseStarting(frame, index) === "update",
  )
  const start = changes ? "returning" : "select"
  const index = frame.items.findIndex((item) => item.word === start)
  return index === -1 ? [] : outputAfter({ frame, at: index + 1 }, names, depth)
}

/** Reads the list of expressions that starts at a place, after `SELECT` or `RETURNING`. */
function outputAfter(place: Place, names: Names, depth: number): SourceColumn[] {
  const { frame } = place
  const { end } = segmentAt(place)
  const sources = sourcesIn(place, names, depth).filter((source) => !source.qualifiedOnly)
  let { at } = place
  if (/^(?:all|distinct)$/.test(wordAt(frame, at))) at += 1
  if (wordAt(frame, at) === "on") at += 2
  const columns: SourceColumn[] = []
  let expression: Item[] = []
  for (; at < end && clauseStarting(frame, at) === ""; at += 1) {
    const item = frame.items[at]
    if (!item) break
    if (item.word === ",") {
      columns.push(...outputColumns(expression, sources, names))
      expression = []
    } else {
      expression.push(item)
    }
  }
  return [...columns, ...outputColumns(expression, sources, names)]
}

/** Returns the columns that one expression of a `SELECT` list gives. */
function outputColumns(
  expression: readonly Item[],
  sources: readonly Source[],
  names: Names,
): SourceColumn[] {
  const last = expression.at(-1)
  const previous = expression.at(-2)
  if (!last) return []
  const qualifier = previous?.word === "." ? (expression.at(-3)?.name ?? null) : null
  const isQualified = ({ name }: Source) =>
    name === null ? qualifier === null : names.key(name) === qualifier
  if (last.word === "*" && (!previous || previous.word === ".")) {
    return sources
      .filter((source) => !previous || isQualified(source))
      .flatMap((source) => source.columns)
  }
  if (last.group) {
    // A function gives its name to its column.
    const name = previous?.name ?? null
    return name === null ? [] : [{ name, typeName: "", generated: false }]
  }
  if (last.name === null) return []
  if (!previous || previous.word === ".") {
    const column = sources
      .filter((source) => !previous || isQualified(source))
      .flatMap((source) => source.columns)
      .find((candidate) => names.key(candidate.name) === last.name)
    return [column ?? { name: last.name, typeName: "", generated: false }]
  }
  // `a + b` has no name, `a AS b` and `a b` do.
  if (previous.word !== "as" && previous.word !== "" && previous.word !== "end") return []
  const value = expression.slice(0, previous.word === "as" ? -2 : -1)
  const isColumn = value.every((item) => item.word === "." || (item.word === "" && !item.group))
  const typeName = isColumn ? (outputColumns(value, sources, names)[0]?.typeName ?? "") : ""
  return [{ name: last.name, typeName, generated: false }]
}

/** Returns the names that the `SELECT` around a place gives with `AS`, for `ORDER BY`. */
export function outputNamesAt(place: Place, names: Names): SourceColumn[] {
  const { frame } = place
  const { start } = segmentAt(place)
  return wordAt(frame, start) === "select" ? outputAfter({ frame, at: start + 1 }, names, 0) : []
}

/** Tells whether the segment a place is in already has a `FROM`. */
export function hasFrom(place: Place): boolean {
  const { start, end } = segmentAt(place)
  for (let index = start; index < end; index += 1) {
    if (clauseStarting(place.frame, index) === "from") return true
  }
  return false
}
