// What the formatter knows about a statement before it lays it out: its words with their comments,
// its brackets, its clauses, and where a space goes when everything is on one line.
import type { Dialect } from "../core/dialect.ts"
import { type Token, tokenize } from "./tokenizer.ts"

/** A comment, which belongs to the word that follows it. */
export interface Comment {
  /** The position of its token among the tokens that are not whitespace. */
  index: number
  text: string
  /** Line breaks between it and what comes before, in the source. */
  breaks: number
}

/** Anything but whitespace and comments. */
export interface Word {
  /** The position of its token among the tokens that are not whitespace. */
  index: number
  kind: Token["kind"]
  /** The text to write: keywords are in upper case. */
  text: string
  /** The keyword it is, in lower case; empty for anything else, such as a name spelled like one. */
  keyword: string
  comments: Comment[]
  /** Line breaks between it and what comes before, comments included, in the source. */
  breaks: number
  /** Something separates it from the word before it in the source. */
  apart: boolean
  /** A space goes before it when it does not start a line. */
  space: boolean
  /** An operator with nothing on its left, as in `-1`. */
  unary: boolean
  /** It must start a line: `'a' 'b'` is one string on two lines, and an error on one. */
  startsLine: boolean
  /** It is the first of its statement, or the end of the text: a blank line may come before it. */
  startsStatement: boolean
}

/** Brackets, or `CASE ... END`, with what they hold. */
export interface Group {
  open: Word
  children: Node[]
  close: Word
  /** The clauses when it holds a query, else empty. */
  clauses: Clause[]
  /** The width on one line, once measured. */
  width: number
}

/** A word, or a group. Exactly one of the two is set. */
export interface Node {
  word: Word | undefined
  group: Group | undefined
}

/**
 * How a clause is written when it does not fit on a line.
 *
 * - `list`: one item per line, under the keyword.
 * - `conditions`: one `AND` or `OR` per line, whether it fits or not.
 * - `ctes`: one common table expression after the other, not indented.
 * - `flow`: as it comes, with line breaks before `AND` and `OR`.
 */
export type ClauseStyle = "list" | "conditions" | "ctes" | "flow"

/** A part of a query that starts a line. */
export interface Clause {
  style: ClauseStyle
  nodes: Node[]
  /** How many of the nodes are its name, such as `GROUP BY`. */
  head: number
}

/** A statement: words that are not laid out as a query, then a query. Either may be empty. */
export interface Statement {
  prefix: Node[]
  clauses: Clause[]
  semicolon: Word | undefined
}

/** A whole text. `end` is an empty word that holds the comments after the last statement. */
export interface Script {
  statements: Statement[]
  end: Word
}

// Groups nested deeper than this are read as plain words, so that no input exhausts the stack.
const maxDepth = 200

const operands: ReadonlySet<string> = new Set([
  "identifier",
  "quoted-identifier",
  "string",
  "number",
  "positional-parameter",
  "named-parameter",
  "variable",
])
/** What can come between `INSERT` and `INTO`, or `DELETE` and `FROM`. */
const changeModifiers: ReadonlySet<string> = new Set(
  "ignore low_priority high_priority delayed quick".split(" "),
)
const queryStarts: ReadonlySet<string> = new Set(
  "select with values insert update delete merge table".split(" "),
)
const setOperations: ReadonlySet<string> = new Set(["union", "intersect", "except"])
const joinPrefixes: ReadonlySet<string> = new Set(
  "natural inner left right full cross outer".split(" "),
)

/** Returns how many line breaks `text` holds; `\r\n` is one. */
export function countBreaks(text: string): number {
  return text.match(/\r\n|\r|\n/g)?.length ?? 0
}

/** The keyword at `index`, in lower case, or an empty string. */
export function keywordAt(nodes: Node[], index: number): string {
  return nodes[index]?.word?.keyword ?? ""
}

/** The text of the word at `index`, in lower case, or an empty string. */
function textAt(nodes: Node[], index: number): string {
  return nodes[index]?.word?.text.toLowerCase() ?? ""
}

/** The group at `index` when it is in brackets rather than a `CASE`. */
function bracketsAt(nodes: Node[], index: number): Group | undefined {
  const group = nodes[index]?.group
  return group !== undefined && group.open.text === "(" ? group : undefined
}

/** Tells whether a word ends a statement, or separates those that another one holds. */
function isEnd({ kind, text }: Word): boolean {
  return text === ";" || kind === "delimiter"
}

/** Tells whether nothing on the left of an operator can be its operand. */
function expectsOperand(before: Word | undefined, { words }: Dialect): boolean {
  if (before === undefined || before.kind === "operator") return true
  if (before.kind === "punctuation") return before.text !== ")" && before.text !== "]"
  const { keyword } = before
  if (words.format.values.has(keyword)) return false
  return words.isReserved(keyword) || keyword === "by" || keyword === "between"
}

/** Tells whether two texts would be read differently without a space between them. */
function wouldMerge(before: string, after: string, dialect: Dialect): boolean {
  const tokens = tokenize(before + after, dialect)
  return tokens.length !== 2 || tokens[0]?.text !== before
}

/** Tells whether a space goes between two words that are on the same line. */
function needsSpace(before: Word, word: Word, dialect: Dialect): boolean {
  const left = before.text
  const right = word.text
  // A colon is a slice, a psql variable or a mistake: the author knows better.
  if ([before, word].some(({ kind, text }) => kind === "unknown" || text === ":")) return word.apart
  if (left === "(" || left === "[") return false
  if (right === ")" || right === "]" || right === "," || right === ";") return false
  if (left === "," || left === ";") return true
  // `END$$` and `END $$` are both usual.
  if (word.kind === "delimiter") return word.apart

  const tight =
    (before.unary && word.kind !== "operator") ||
    [left, right].some((text) => text === "." || text === ".." || text === "::") ||
    (right === "[" && (!expectsOperand(before, dialect) || before.keyword === "array")) ||
    (right === "(" &&
      (before.kind === "identifier" ||
        before.kind === "quoted-identifier" ||
        dialect.words.format.functions.has(before.keyword)))
  if (tight) return word.apart && right !== "(" && right !== "[" && wouldMerge(left, right, dialect)
  // Such as a parameter that ends a slice: `a[1:n]`.
  if (operands.has(before.kind) && operands.has(word.kind)) return word.apart
  return true
}

/** Turns tokens into words. The last one is empty and holds the comments that end the text. */
function readWords(tokens: Token[], dialect: Dialect): Word[] {
  const { unaryOperators, keywordsAfterAs } = dialect.words.format
  const words: Word[] = []
  let comments: Comment[] = []
  let breaks = 0
  let apart = false
  let index = 0
  let before: Word | undefined

  function add(kind: Token["kind"], text: string): void {
    const isName = before?.keyword === "as" && !keywordsAfterAs.has(text.toLowerCase())
    const isKeyword = kind === "keyword" && !isName
    const word: Word = {
      index,
      kind,
      text: isKeyword ? text.toUpperCase() : text,
      keyword: isKeyword ? text.toLowerCase() : "",
      comments,
      breaks,
      apart,
      space: false,
      unary: kind === "operator" && unaryOperators.has(text) && expectsOperand(before, dialect),
      startsLine: kind === "string" && before?.kind === "string" && breaks > 0,
      startsStatement: before === undefined || isEnd(before) || text === "",
    }
    if (before !== undefined && text !== "") word.space = needsSpace(before, word, dialect)
    words.push(word)
    before = word
    comments = []
    breaks = 0
    apart = false
  }

  for (const token of tokens) {
    if (token.kind === "whitespace") {
      breaks += countBreaks(token.text)
      apart = true
      continue
    }
    if (token.kind === "line-comment" || token.kind === "block-comment") {
      comments.push({ index, text: token.text, breaks })
      breaks = 0
      apart = true
    } else {
      add(token.kind, token.text)
    }
    index += 1
  }
  add("whitespace", "")
  return words
}

/** Finds the groups among the words of a statement. A bracket without its pair is a plain word. */
function readNodes(words: Word[]): Node[] {
  const root: Node[] = []
  const stack: { open: Word; children: Node[] }[] = []
  let current = root

  /** Closes the innermost group; without `close`, its content goes to the group around it. */
  function pop(close: Word | undefined): void {
    const top = stack.pop()
    if (top === undefined) return
    const parent = stack[stack.length - 1]?.children ?? root
    if (close === undefined || stack.length >= maxDepth) {
      parent.push({ word: top.open, group: undefined })
      for (const child of top.children) parent.push(child)
      if (close !== undefined) parent.push({ word: close, group: undefined })
    } else {
      const { open, children } = top
      const clauses = open.text === "(" && isQuery(children) ? readClauses(children) : []
      parent.push({ word: undefined, group: { open, children, close, clauses, width: -1 } })
    }
    current = parent
  }

  for (const word of words) {
    const { text, keyword } = word
    if (word.kind === "punctuation" && (text === ")" || text === "]")) {
      const open = text === ")" ? "(" : "["
      if (stack.some((entry) => entry.open.text === open)) {
        while (stack[stack.length - 1]?.open.text !== open) pop(undefined)
        pop(word)
        continue
      }
    } else if (keyword === "end" && stack[stack.length - 1]?.open.keyword === "case") {
      pop(word)
      continue
    } else if (
      keyword === "case" ||
      (word.kind === "punctuation" && (text === "(" || text === "["))
    ) {
      const children: Node[] = []
      stack.push({ open: word, children })
      current = children
      continue
    }
    current.push({ word, group: undefined })
  }
  while (stack.length > 0) pop(undefined)
  return root
}

/** Tells whether the nodes from `start` on, in brackets or in a statement, are a query. */
function isQuery(nodes: Node[], start = 0): boolean {
  const first = keywordAt(nodes, start)
  let next = start + 1
  while (changeModifiers.has(keywordAt(nodes, next))) next += 1
  const second = keywordAt(nodes, next)
  // `INSERT OR IGNORE INTO` and `REPLACE INTO`: some engines have them.
  if (first === "insert" && second === "or") return true
  if (first === "insert" || first === "replace" || first === "merge") return second === "into"
  if (first === "delete") return second === "from"
  if (first === "values") return bracketsAt(nodes, start + 1) !== undefined
  if (first !== "") return queryStarts.has(first)
  const inner = bracketsAt(nodes, start)
  if (inner === undefined || inner.clauses.length === 0) return false
  return (
    nodes.length === start + 1 ||
    setOperations.has(second) ||
    second === "order" ||
    second === "limit"
  )
}

/** Returns how many words the join that starts at `index` takes, `JOIN` included; 0 without one. */
function joinLength(nodes: Node[], index: number): number {
  let at = index
  // After SELECT or another keyword, STRAIGHT_JOIN only gives an order to the server.
  const isStraight = keywordAt(nodes, at) === "straight_join"
  if (isStraight && index > 0 && keywordAt(nodes, index - 1) === "") return 1
  while (joinPrefixes.has(keywordAt(nodes, at))) at += 1
  return keywordAt(nodes, at) === "join" ? at + 1 - index : 0
}

/** Splits a query into clauses, not looking inside its groups. */
function readClauses(nodes: Node[]): Clause[] {
  const clauses: Clause[] = []
  /** The keyword the query starts with, after its common table expressions. */
  let verb = ""
  let expectsQuery = true
  let inCtes = false
  /** The keyword that starts the current clause; `join` for every kind of join. */
  let current = ""

  /** The style and the length of the name of the clause that starts at `index`, if one does. */
  function clauseAt(index: number): { style: ClauseStyle; head: number } | undefined {
    const keyword = keywordAt(nodes, index)
    const next = keywordAt(nodes, index + 1)
    const previous = keywordAt(nodes, index - 1)

    if (expectsQuery || inCtes || (verb === "insert" && keyword === "with")) {
      if (inCtes && !queryStarts.has(keyword)) return undefined
      if (previous === "with" && !expectsQuery) return undefined
      expectsQuery = false
      inCtes = keyword === "with"
      if (inCtes) return { style: "ctes", head: next === "recursive" ? 2 : 1 }
      verb = keyword === "replace" ? "insert" : keyword
      if (keyword === "values") return { style: "list", head: 1 }
      if (keyword !== "select") return { style: "flow", head: 1 }
    }
    if (verb === "merge") {
      if (keyword === "returning") return { style: "list", head: 1 }
      return keyword === "using" || keyword === "when" ? { style: "flow", head: 1 } : undefined
    }

    const join = joinLength(nodes, index)
    if (join > 0) return { style: "flow", head: join }

    switch (keyword) {
      case "select": {
        if (next !== "distinct" && next !== "all") return { style: "list", head: 1 }
        const on = keywordAt(nodes, index + 2) === "on" && bracketsAt(nodes, index + 3)
        return { style: "list", head: on ? 4 : 2 }
      }
      case "from":
        if (previous === "delete" || changeModifiers.has(previous)) return undefined
        if (previous === "distinct" && /^(is|not)$/.test(keywordAt(nodes, index - 2))) {
          return undefined
        }
        return { style: "list", head: 1 }
      case "where":
        // The predicate of the index in ON CONFLICT (a) WHERE b DO UPDATE.
        if (current === "on") return undefined
        return { style: "conditions", head: 1 }
      case "having":
        return { style: "conditions", head: 1 }
      case "group":
      case "order":
        return next === "by" ? { style: "list", head: 2 } : undefined
      case "set":
      case "returning":
      case "window":
        return { style: "list", head: 1 }
      case "values":
        // In ON DUPLICATE KEY UPDATE a = VALUES(a), it is a function.
        return verb === "insert" && current !== "on" ? { style: "list", head: 1 } : undefined
      case "using":
        return verb === "delete" && current !== "join" ? { style: "list", head: 1 } : undefined
      case "on":
        // ON DUPLICATE KEY UPDATE
        if (next === "duplicate") return { style: "list", head: 4 }
        return next === "conflict" ? { style: "flow", head: 2 } : undefined
      case "union":
      case "intersect":
      case "except":
        expectsQuery = true
        return { style: "flow", head: next === "all" || next === "distinct" ? 2 : 1 }
      case "limit":
      case "offset":
      case "fetch":
        return { style: "flow", head: 1 }
      case "for":
        return /^(update|share|no|key)$/.test(textAt(nodes, index + 1))
          ? { style: "flow", head: 1 }
          : undefined
      case "with":
        // What ends a view: WITH NO DATA, WITH LOCAL CHECK OPTION.
        return /^(no|check|local|cascaded)$/.test(textAt(nodes, index + 1))
          ? { style: "flow", head: 1 }
          : undefined
      default:
        return undefined
    }
  }

  let index = 0
  while (index < nodes.length) {
    const start = clauseAt(index)
    if (start === undefined && clauses.length > 0) {
      const node = nodes[index]
      if (node !== undefined) clauses[clauses.length - 1]?.nodes.push(node)
      index += 1
      continue
    }
    const { style, head } = start ?? { style: "flow", head: 1 }
    current = joinLength(nodes, index) > 0 ? "join" : keywordAt(nodes, index)
    clauses.push({ style, nodes: nodes.slice(index, index + head), head })
    index += head
  }

  // INSERT INTO t (a) and WITH t (a) AS name columns: they are not function calls.
  for (const { nodes: words } of clauses) {
    if (!/^(?:insert|replace|with)$/.test(keywordAt(words, 0))) continue
    for (const { group } of words) if (group?.open.text === "(") group.open.space = true
  }
  return clauses
}

/** Returns where the query of a statement starts, or the length of the statement without one. */
function queryStart(nodes: Node[]): number {
  const first = keywordAt(nodes, 0)
  if (isQuery(nodes)) return 0
  // CREATE VIEW v AS SELECT, DECLARE c CURSOR FOR SELECT, EXPLAIN (ANALYZE) SELECT.
  const before = first === "declare" ? "for" : "as"
  if (/^(explain|create|prepare|declare)$/.test(first)) {
    for (let index = 1; index < nodes.length; index += 1) {
      if (first !== "explain" && keywordAt(nodes, index - 1) !== before) continue
      if (isQuery(nodes, index)) return index
    }
  }
  return nodes.length
}

/** Leaves the space between a name and a bracket as it is: `f(a int)`, `REFERENCES t (id)`. */
function keepNameSpacing(nodes: Node[]): void {
  let before: Node | undefined
  for (const node of nodes) {
    const { group } = node
    if (group !== undefined) {
      const kind = before?.word?.kind
      const { open } = group
      if (open.text === "(" && (kind === "identifier" || kind === "quoted-identifier")) {
        open.space = open.apart
      }
      if (group.clauses.length === 0) keepNameSpacing(group.children)
    }
    before = node
  }
}

function readStatement(words: Word[], semicolon: Word | undefined): Statement {
  const nodes = readNodes(words)
  const start = queryStart(nodes)
  const prefix = nodes.slice(0, start)
  keepNameSpacing(prefix)
  return { prefix, clauses: readClauses(nodes.slice(start)), semicolon }
}

/** Reads the structure of any text, whether it is correct SQL or not. */
export function readScript(tokens: Token[], dialect: Dialect): Script {
  const words = readWords(tokens, dialect)
  const end = words[words.length - 1] as Word
  const statements: Statement[] = []
  let start = 0
  // Statements end at every semicolon, even in brackets: one that lacks a closing bracket, as while
  // typing, does not change the next ones.
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index] as Word
    if (word !== end && !isEnd(word)) continue
    if (word !== end || index > start) {
      statements.push(readStatement(words.slice(start, index), word === end ? undefined : word))
    }
    start = index + 1
  }
  return { statements, end }
}
