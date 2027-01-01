// Suggests what to type next in a statement. It looks at the clause around the cursor instead of
// parsing the whole statement, so it works on text that is not valid yet.
import type { CatalogSnapshot, CompletionWords, Dialect, Relation } from "../core/index.ts"
import {
  clauseAt,
  expectsRelation,
  hasFrom,
  Names,
  namedQueriesAt,
  openingQuote,
  outputNamesAt,
  type Place,
  readPlace,
  type Source,
  type SourceColumn,
  sourceOf,
  sourcesAt,
  unquote,
  wordAt,
} from "./completion-scope.ts"
import {
  closingQuote,
  lastSpaceBefore,
  readTokens,
  type Token,
  tokenAfter,
  tokenize,
  wordBefore,
} from "./tokenizer.ts"

/** What a suggestion is. A `relation` is also an alias, or a query named by `WITH`. */
export type SuggestionKind = "column" | "relation" | "schema" | "function" | "keyword"

/** Something that can be typed at the cursor. */
export interface Suggestion {
  readonly kind: SuggestionKind
  /** What to show. */
  readonly label: string
  /** The SQL that replaces the range, quoted when needed. */
  readonly text: string
  /**
   * More about it, or an empty text: the type of a column, what a relation is, the arguments of a
   * function.
   */
  readonly detail: string
}

/** What can be typed at the cursor, the best first. */
export interface Completion {
  /** The range to replace with the text of the suggestion. Both are the cursor when it is empty. */
  readonly start: number
  readonly end: number
  readonly suggestions: readonly Suggestion[]
}

/** What is being typed, and the tokens of the statement on both sides of it. */
interface Typed {
  readonly start: number
  readonly end: number
  /** The beginning of the name, without its quote. */
  readonly prefix: string
  /** The quote that the name starts with, or an empty text. */
  readonly quote: string
  readonly before: readonly Token[]
  readonly after: readonly Token[]
  /** True when a parenthesis already follows. */
  readonly called: boolean
}

/** What comes before a `*` that means every column. Elsewhere it multiplies. */
const beforeStar: ReadonlySet<string> = new Set([
  "select",
  "distinct",
  "all",
  "returning",
  ",",
  ".",
])

/** The clauses that are followed by names or keywords, never by an expression. */
const clausesWithoutFunctions: ReadonlySet<string> = new Set([
  "",
  "into",
  "references",
  "table",
  "truncate",
  "update",
  "view",
])

function isSemicolon(token: Token | undefined): boolean {
  return token?.text === ";" || token?.kind === "delimiter"
}

/** Reads what is being typed, or returns null where nothing can be suggested. */
function readTyped(
  sql: string,
  cursor: number,
  tokens: readonly Token[],
  dialect: Dialect,
): Typed | null {
  const index = tokenAfter(tokens, cursor - 1)
  const token = cursor > 0 ? tokens[index] : undefined
  let start = cursor
  let end = cursor
  // Where the text after the cursor starts to count: the rest of the word does not.
  let resume = cursor
  let prefix = ""
  let quote = ""
  const isInside = token !== undefined && (cursor < token.end || !token.closed)
  switch (token?.kind) {
    case "line-comment":
    case "number":
    case "positional-parameter":
    case "named-parameter":
    case "variable":
      return null
    case "string":
    case "block-comment":
      if (isInside) return null
      break
    case "keyword":
    case "identifier":
      start = token.start
      resume = token.end
      prefix = sql.slice(start, cursor)
      break
    case "quoted-identifier": {
      if (!isInside) return null
      start = token.start
      // A name that is not closed yet takes the next quote for its end, and leaves another open.
      const isClosed = tokens.every(
        (other) => other.closed || other.kind !== "quoted-identifier" || other.start < start,
      )
      if (isClosed) end = token.end
      resume = end
      prefix = unquote(sql.slice(start, cursor), dialect)
      quote = openingQuote(token.text, dialect)
      break
    }
  }
  // The statement goes from after a semicolon to before another one.
  let first = Math.min(index + 1, tokens.length)
  while (first > 0 && !(isSemicolon(tokens[first - 1]) && (tokens[first - 1]?.end ?? 0) <= start)) {
    first--
  }
  let last = index
  while (
    last < tokens.length &&
    !(isSemicolon(tokens[last]) && (tokens[last]?.start ?? 0) >= resume)
  ) {
    last++
  }
  const before = tokensBefore(sql, tokens, first, start, dialect)
  const after = tokensFrom(sql, tokens, resume, last, dialect)
  return { start, end, prefix, quote, before, after, called: after[0]?.text === "(" }
}

// The two sides of the cursor are read apart: in `o. FROM`, FROM would be taken for the name of a
// column. Only what is next to the cursor can differ from the tokens of the whole text, so only that
// is read again. The offsets of these tokens mean nothing.

/** The tokens of the text that starts with the token `first` and ends at `end`. */
function tokensBefore(
  sql: string,
  tokens: readonly Token[],
  first: number,
  end: number,
  dialect: Dialect,
): Token[] {
  const space = lastSpaceBefore(tokens, end, first)
  const from = space === -1 ? first : space
  const text = sql.slice(tokens[from]?.start ?? sql.length, end)
  const word = space === -1 ? "" : (wordBefore(tokens, space) ?? "")
  return tokens.slice(first, from).concat(readTokens(text, 0, word, () => false, dialect))
}

/** The tokens of the text that starts at `start` and ends before the token `last` or a semicolon. */
function tokensFrom(
  sql: string,
  tokens: readonly Token[],
  start: number,
  last: number,
  dialect: Dialect,
): Token[] {
  let next = tokenAfter(tokens, start)
  let isFound = false
  const text = sql.slice(0, tokens[last]?.start ?? sql.length)
  const isKnown = (at: number, before: string) => {
    while (next < last && (tokens[next]?.start ?? 0) < at) {
      next++
    }
    isFound = next < last && tokens[next]?.start === at && wordBefore(tokens, next) === before
    return isFound
  }
  const read = readTokens(text, start, "", isKnown, dialect)
  const semicolon = read.findIndex(isSemicolon)
  if (semicolon !== -1) return read.slice(0, semicolon)
  return isFound ? read.concat(tokens.slice(next, last)) : read
}

/** How well a name matches what is typed. Lower is better. */
const exact = 0
const startsWith = 1
const wordStartsWith = 2
const fuzzy = 3

/** Tells how `name` matches `typed`, or returns null. Both are in lower case. */
function matchName(typed: string, name: string): number | null {
  if (typed === "" || name.startsWith(typed)) return name === typed ? exact : startsWith
  let result: number | null = null
  for (let start = 1; start < name.length; start += 1) {
    if (!name.startsWith(typed, start)) continue
    if (/[^a-z0-9\u0080-\uffff]/.test(name.charAt(start - 1))) return wordStartsWith
    result = fuzzy
  }
  // One letter in the middle of a word says too little.
  if (typed.length < 2) return null
  if (result !== null) return result
  // The letters in order, from the start of a word: `cid` for `customer_id`.
  for (let start = 0; start < name.length; start += 1) {
    if (name[start] !== typed[0]) continue
    if (start > 0 && /[a-z0-9\u0080-\uffff]/.test(name.charAt(start - 1))) continue
    let found = 0
    for (let at = start; at < name.length && found < typed.length; at += 1) {
      if (name[at] === typed[found]) found += 1
    }
    if (found === typed.length) return fuzzy
  }
  return null
}

interface Ranked {
  readonly match: number
  readonly group: number
  readonly order: number
  readonly suggestion: Suggestion
}

/** Collects the suggestions that match what is typed. Each group added ranks after the others. */
class Suggestions {
  readonly prefix: string
  private readonly quoteTyped: string
  private readonly dialect: Dialect
  private readonly words: CompletionWords
  private readonly found: Ranked[] = []
  private readonly seen = new Set<string>()
  private group = 0

  constructor(typed: Typed, dialect: Dialect) {
    this.prefix = typed.prefix.toLowerCase()
    this.quoteTyped = typed.quote
    this.dialect = dialect
    this.words = dialect.words.completion
  }

  /** Ranks what is added from now on after what was, when they match equally well. */
  nextGroup(): void {
    this.group += 1
  }

  /** Writes a name as SQL. Whoever typed a quote gets quotes. */
  quote(name: string): string {
    const quote = this.quoteTyped
    const closing = closingQuote(quote)
    if (quote !== closing && !name.includes(closing)) return `${quote}${name}${closing}`
    return quote === "" || quote !== closing
      ? this.dialect.quoteIdentifier(name)
      : `${quote}${name.replaceAll(quote, quote + quote)}${quote}`
  }

  /** Matches the names of something and returns how well the best one does, or null. */
  match(...names: string[]): number | null {
    let best: number | null = null
    for (const name of names) {
      const match = matchName(this.prefix, name.toLowerCase())
      if (match !== null && (best === null || match < best)) best = match
    }
    return best
  }

  add(match: number | null, suggestion: Suggestion): void {
    if (match === null) return
    const key = `${suggestion.kind} ${suggestion.text}`
    if (this.seen.has(key)) return
    this.seen.add(key)
    this.found.push({ match, group: this.group, order: this.found.length, suggestion })
  }

  addKeywords(words: readonly string[]): void {
    if (this.quoteTyped !== "") return
    for (const word of words) {
      const match = this.match(word)
      // Letters found here and there in a keyword are noise next to names.
      if (match === fuzzy) continue
      this.add(match, { kind: "keyword", label: word, text: word, detail: "" })
    }
  }

  /**
   * Adds every other keyword that starts with what is typed. Nothing says that they fit here, so
   * even the exact word does not come before a name: `to` gives `total` first.
   */
  addAllKeywords(): void {
    if (this.prefix === "" || this.quoteTyped !== "") return
    this.nextGroup()
    const start = this.prefix.toUpperCase()
    for (const word of this.words.keywords) {
      if (!word.startsWith(start)) continue
      this.add(startsWith, { kind: "keyword", label: word, text: word, detail: "" })
    }
  }

  addColumn(column: SourceColumn, qualifier: string | null = null): void {
    const match = this.match(column.name)
    if (match === null) return
    const name = this.quote(column.name)
    const text = qualifier === null ? name : `${this.dialect.quoteIdentifier(qualifier)}.${name}`
    this.add(match, { kind: "column", label: text, text, detail: column.typeName })
  }

  /** Adds something that columns can be read from: a relation, an alias, a named query. */
  addRelation(name: string, detail: string): void {
    const text = this.quote(name)
    this.add(this.match(name), { kind: "relation", label: text, text, detail })
  }

  addFunctions(returnsRows: boolean, called: boolean): void {
    if (this.quoteTyped !== "") return
    for (const known of this.words.functions) {
      if (returnsRows && !known.returnsRows) continue
      const { name, signature } = known
      const text = called ? name : signature === "()" ? `${name}()` : `${name}(`
      this.add(this.match(name), { kind: "function", label: name, text, detail: signature })
    }
  }

  ranked(): Suggestion[] {
    return this.found
      .sort((a, b) => a.match - b.match || a.group - b.group || a.order - b.order)
      .map((ranked) => ranked.suggestion)
  }
}

function describeKind(relation: Relation): string {
  return relation.kind.replaceAll("-", " ")
}

/** The context of a completion, for the functions that fill `out`. */
interface Context {
  readonly place: Place
  readonly names: Names
  readonly catalog: CatalogSnapshot | null
  readonly called: boolean
  readonly dialect: Dialect
  readonly out: Suggestions
}

/** Adds what follows a dot: the columns of a source or the relations of a schema. */
function addMembers({ place, names, catalog, out }: Context): void {
  const { frame, at } = place
  const path: string[] = []
  for (let index = at - 1; wordAt(frame, index) === "."; index -= 2) {
    const name = frame.items[index - 1]?.name ?? null
    if (name === null) return
    path.unshift(name)
  }
  const [first = ""] = path
  const isRelation = expectsRelation({ frame, at: at - path.length * 2 })
  if (!isRelation) {
    const sources = sourcesAt(place, names).flat()
    const source = sources.find((candidate) =>
      path.length === 1
        ? candidate.name !== null && names.key(candidate.name) === first
        : names.key(candidate.origin) === path.join("."),
    )
    // Without a source, FROM is probably not written yet.
    const relation = source || sources.length > 0 ? null : names.find(path)
    const found = source ?? (relation ? sourceOf(relation) : null)
    if (found) {
      for (const column of found.columns) out.addColumn(column)
      return
    }
  }
  if (path.length > 1 && first !== names.key(catalog?.database ?? "")) return
  const schema = path.at(-1)
  for (const relation of names.all()) {
    if (names.key(relation.schema) === schema) {
      out.addRelation(relation.name, describeKind(relation))
    }
  }
}

/** Adds what can follow `FROM`, `JOIN`, `INTO`, `UPDATE`, `TABLE`. */
function addRelations({ place, names, catalog, called, dialect, out }: Context): void {
  const { frame, at } = place
  const clause = clauseAt(place)
  for (const name of namedQueriesAt(place)) out.addRelation(name, "with query")
  out.nextGroup()
  const others: Relation[] = []
  const ofSystem: Relation[] = []
  for (const relation of names.all()) {
    if (dialect.isSystemSchema(relation.schema)) ofSystem.push(relation)
    else if (names.isVisible(relation)) out.addRelation(relation.name, describeKind(relation))
    else others.push(relation)
  }
  const addQualified = (relation: Relation) => {
    const match = out.match(relation.name, `${relation.schema}.${relation.name}`)
    if (match === null) return
    const name = out.quote(relation.name)
    const text = names.isVisible(relation)
      ? name
      : `${dialect.quoteIdentifier(relation.schema)}.${name}`
    out.add(match, { kind: "relation", label: text, text, detail: describeKind(relation) })
  }
  out.nextGroup()
  others.forEach(addQualified)
  out.nextGroup()
  for (const { name } of catalog?.schemas ?? []) {
    if (out.prefix === "" && dialect.isSystemSchema(name)) continue
    const text = out.quote(name)
    out.add(out.match(name), { kind: "schema", label: text, text, detail: "schema" })
  }
  out.nextGroup()
  const readsRows = /^(?:from|join|on|using)$/.test(clause)
  if (readsRows) out.addFunctions(true, called)
  out.nextGroup()
  if (out.prefix !== "") ofSystem.forEach(addQualified)
  out.nextGroup()
  if (readsRows) out.addKeywords(dialect.words.completion.relationStarts)
  else if (clause === "table" || clause === "view") out.addKeywords(["IF EXISTS"])
  if (wordAt(frame, at - 1) === "truncate") out.addKeywords(["TABLE"])
}

/** Adds the columns that can be named in an expression, those of the nearest query first. */
function addColumnsInScope({ place, names, out }: Context, levels: readonly Source[][]): void {
  const known = new Set<string>()
  for (const level of levels) {
    const sources = level.filter((source) => !source.qualifiedOnly)
    const counts = new Map<string, number>()
    for (const { name } of sources.flatMap((source) => source.columns)) {
      const key = names.key(name)
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    for (const source of sources) {
      for (const column of source.columns) {
        const key = names.key(column.name)
        const isAmbiguous = (counts.get(key) ?? 0) > 1 || known.has(key)
        out.addColumn(column, isAmbiguous ? source.name : null)
      }
    }
    for (const name of counts.keys()) known.add(name)
    out.nextGroup()
  }
  if (/^(?:order|group)$/.test(clauseAt(place))) {
    for (const column of outputNamesAt(place, names)) {
      if (!known.has(names.key(column.name))) out.addColumn(column)
    }
    out.nextGroup()
  }
  for (const { name, origin } of levels.flat()) {
    if (name !== null) out.addRelation(name, origin === name ? "" : origin)
  }
  out.nextGroup()
}

/** Adds columns of every visible relation, for a `SELECT` list typed before its `FROM`. */
function addAnyColumns({ names, dialect, out }: Context): void {
  for (const relation of names.all()) {
    if (dialect.isSystemSchema(relation.schema) || !names.isVisible(relation)) continue
    for (const column of relation.columns) {
      out.addColumn({ ...column, typeName: `${column.typeName} · ${relation.name}` })
    }
  }
  out.nextGroup()
}

/** Tells whether the item before the place ends a name, a value or an expression. */
function followsValue({ frame, at }: Place, { values }: CompletionWords): boolean {
  const previous = frame.items[at - 1]
  if (!previous) return false
  if (previous.word === "*") return beforeStar.has(wordAt(frame, at - 2))
  return previous.word === "" || previous.word === "]" || values.has(previous.word)
}

/** Returns the words that can start a query at the place, or null when none is expected. */
function startsAt(
  { frame, at }: Place,
  { statementStarts, queryStarts, explainOptions }: CompletionWords,
): readonly string[] | null {
  const previous = wordAt(frame, at - 1)
  const first = wordAt(frame, 0)
  if (at === 0) {
    if (!frame.parent) return statementStarts
    // WITH name AS (...)
    const opener = wordAt(frame.parent, frame.index - 1)
    return opener === "as" || opener === "materialized" ? queryStarts : null
  }
  if (previous === "as" && (first === "create" || first === "prepare")) return queryStarts
  if (first === "explain" && (at === 1 || /^(?:analyze|analyse|verbose)$/.test(previous))) {
    return [...queryStarts, ...explainOptions]
  }
  if (first === "explain" && at === 2 && frame.items[1]?.group) return queryStarts
  if (/^(?:all|distinct)$/.test(previous)) {
    return /^(?:union|intersect|except)$/.test(wordAt(frame, at - 2)) ? queryStarts : null
  }
  // After the last query of WITH.
  const isNamedQuery = /^(?:as|materialized)$/.test(wordAt(frame, at - 2))
  const inWith = first === "with" && clauseAt({ frame, at }) === ""
  return inWith && isNamedQuery && frame.items[at - 1]?.group ? queryStarts : null
}

/** Adds the columns that a change can write, for the places that take nothing else. */
function addTargetColumns(context: Context, sources: readonly Source[]): void {
  const { names, place } = context
  const { frame, at } = place
  const target = sources[0]
  // What is already in the list of an INSERT cannot be there twice.
  const used = new Set(
    wordAt(frame, at - 1) === "set" ? [] : frame.items.map((item) => item.name ?? ""),
  )
  for (const column of target?.columns ?? []) {
    const isListed = frame.parent !== null && used.has(names.key(column.name))
    if (!column.generated && !isListed) context.out.addColumn(column)
  }
}

/** Adds the columns that both sides of `JOIN ... USING (` have. */
function addSharedColumns({ names, out }: Context, sources: readonly Source[]): void {
  const seen = new Set<string>()
  for (const column of sources.flatMap((source) => source.columns)) {
    const key = names.key(column.name)
    if (seen.has(key)) out.addColumn(column)
    seen.add(key)
  }
}

/** Tells whether `SET` expects the name of a column at the place, not a value. */
function expectsAssignment({ frame, at }: Place): boolean {
  const previous = wordAt(frame, at - 1)
  if (previous === "set") return true
  if (previous !== "," || clauseAt({ frame, at }) !== "set") return false
  return frame.items.slice(0, at).some((item) => item.word === "set")
}

function addExpression(context: Context, levels: readonly Source[][]): void {
  const { place, called, dialect, out } = context
  const { frame, at } = place
  const clause = clauseAt(place)
  const previous = wordAt(frame, at - 1)
  // VALUES cannot read the table it fills.
  if (clause !== "values") addColumnsInScope(context, levels)
  if (clause === "select" && out.prefix !== "" && !hasFrom(place) && levels.flat().length === 0) {
    addAnyColumns(context)
  }
  if (!clausesWithoutFunctions.has(clause)) {
    out.addFunctions(false, called)
    out.nextGroup()
    if (previous === "select") out.addKeywords(["DISTINCT", "ALL"])
    if (previous === "case") out.addKeywords(["WHEN"])
    if (at === 0) out.addKeywords(["SELECT", "DISTINCT"])
    const { expressionStarts, values } = dialect.words.completion
    if ((clause === "values" || clause === "set") && values.has("default")) {
      out.addKeywords(["DEFAULT"])
    }
    out.addKeywords(expressionStarts)
  }
  out.addAllKeywords()
}

function addSuggestions(context: Context): void {
  const { place, names, dialect, out } = context
  const words = dialect.words.completion
  const { frame, at } = place
  const previous = wordAt(frame, at - 1)
  if (previous === ".") {
    addMembers(context)
    return
  }
  const starts = startsAt(place, words)
  if (starts) {
    out.addKeywords(starts)
    out.addAllKeywords()
    return
  }
  // A new name, a type, a count or a parameter comes next.
  if (/^(?:as|::|:|limit|offset)$/.test(previous)) return
  if (expectsRelation(place)) {
    addRelations(context)
    return
  }
  const isQueryInFrom =
    at === 0 && frame.parent !== null && expectsRelation({ frame: frame.parent, at: frame.index })
  if (isQueryInFrom) {
    out.addKeywords(words.queryStarts)
    return
  }
  const two = `${wordAt(frame, at - 2)} ${previous}`
  const following = words.following.get(two) ?? words.following.get(previous)
  if (following) {
    out.addKeywords(following)
    out.addAllKeywords()
    return
  }
  const clause = clauseAt(place)
  if (followsValue(place, words)) {
    out.addKeywords(words.clauses.get(clause) ?? ["AS"])
    out.addAllKeywords()
    return
  }
  const levels = sourcesAt(place, names)
  if (frame.parent && (at === 0 || previous === ",")) {
    const around = { frame: frame.parent, at: frame.index }
    const outer = levels[1] ?? []
    // `INSERT INTO t (`, `ON CONFLICT (`: a list that is right after the name or the word.
    const isColumnList =
      (clause === "into" || clause === "references" || clause === "conflict") &&
      clauseAt(around) === clause
    if (isColumnList) {
      addTargetColumns(context, clause === "references" ? outer.slice(-1) : outer)
      return
    }
    if (clause === "using" && wordAt(around.frame, around.at - 1) === "using") {
      addSharedColumns(context, outer)
      return
    }
  }
  const target = levels[0]?.[0]
  if (target && expectsAssignment(place)) {
    addTargetColumns(context, [target])
    return
  }
  addExpression(context, levels)
}

/**
 * Suggests what can be typed at the cursor: relations, columns, functions and keywords.
 *
 * What starts with the typed text comes before what only contains it. Among equals, the columns
 * in scope come first. Without a catalog, only keywords and functions are suggested. There is
 * nothing to suggest inside a string, a comment, a number or a parameter.
 *
 * This is a heuristic: the columns of a sub-select or of a `WITH` query are guessed from its
 * `SELECT` list and may be incomplete.
 *
 * @param tokens those of `sql`, when they are already known.
 */
export function complete(
  sql: string,
  cursor: number,
  catalog: CatalogSnapshot | null,
  dialect: Dialect,
  tokens: readonly Token[] = tokenize(sql, dialect),
): Completion {
  const typed = readTyped(sql, cursor, tokens, dialect)
  if (!typed) return { start: cursor, end: cursor, suggestions: [] }
  const out = new Suggestions(typed, dialect)
  const place = readPlace(typed.before, typed.after, dialect)
  const names = new Names(catalog, dialect)
  addSuggestions({ place, names, catalog, called: typed.called, dialect, out })
  return { start: typed.start, end: typed.end, suggestions: out.ranked() }
}
