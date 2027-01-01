// Lists the relations that the rows of a statement are made of, each as often as it is read.
import type { Dialect } from "../core/dialect.ts"
import { type Frame, findNamedQuery, readPlace, wordAt } from "./completion-scope.ts"
import { tokenize } from "./tokenizer.ts"

/** The words after which a comma does not announce another relation. */
const listEnds: ReadonlySet<string> = new Set([
  "with",
  "select",
  "where",
  "group",
  "having",
  "window",
  "order",
  "limit",
  "offset",
  "fetch",
  "for",
  "union",
  "intersect",
  "except",
  "set",
  "returning",
])

/** What comes before the `UPDATE` of `FOR UPDATE`, `DO UPDATE` and `THEN UPDATE`. */
const beforeOtherUpdates: ReadonlySet<string> = new Set(["for", "key", "do", "then"])

/** How many relations are read at most: queries of `WITH` that use each other multiply. */
const maxReads = 1000

/**
 * Returns the names of the relations a statement takes its rows from, as paths such as
 * `["public", "orders"]`. One that is joined to itself is there twice, and so is one inside a
 * query of `WITH` that is used twice. What only a condition or an expression reads is left out:
 * its values are never those of a column of the result.
 *
 * The statement has to be one that the server accepts.
 */
export function relationsRead(sql: string, dialect: Dialect): string[][] {
  const paths: string[][] = []
  let reads = 0

  /** `named` holds the queries of `WITH` being read: inside one, its own name is a table. */
  function readFrame(frame: Frame, named: readonly string[], inFrom: boolean): void {
    const { items } = frame
    let inList = inFrom
    let joined = false
    // Parentheses at the start hold a query, or a join when the frame is an item of FROM.
    let expected = inFrom || (items[0]?.group ?? null) !== null
    for (let at = 0; at < items.length; at += 1) {
      const item = items[at]
      const word = wordAt(frame, at)
      const previous = wordAt(frame, at - 1)
      if (expected && (word === "only" || word === "lateral")) continue
      // `ROWS FROM (f(1), g(2))`: the FROM that follows is read as any other.
      if (expected && word === "rows" && wordAt(frame, at + 1) === "from") continue
      if (expected && item?.group) {
        readFrame(item.group, named, true)
        expected = false
        continue
      }
      if (expected && item && item.name !== null) {
        expected = false
        const path = [item.name]
        while (wordAt(frame, at + 1) === ".") {
          path.push(items[at + 2]?.name ?? "")
          at += 2
        }
        if (previous === "into") {
          readRelation(path, frame, named)
          // An INSERT only returns the rows of its target.
          if (items.some((other) => other.word === "insert")) return
        } else if (!items[at + 1]?.group) {
          // With parentheses it would be a function.
          readRelation(path, frame, named)
        }
        continue
      }
      expected = false
      if (word === ",") {
        expected = inList
      } else if (word === "from") {
        const compares = previous === "distinct" && /^(?:is|not)$/.test(wordAt(frame, at - 2))
        expected = !compares
        inList = inList || expected
      } else if (word === "join" || (word === "straight_join" && inList)) {
        // `SELECT STRAIGHT_JOIN a FROM b` only gives an order to the server.
        expected = true
        joined = true
      } else if (word === "using") {
        // `DELETE FROM a USING b`, not `JOIN b USING (id)` nor `ORDER BY a USING <`.
        expected =
          !joined && items.some((other) => other.word === "delete" || other.word === "merge")
        inList = inList || expected
      } else if (word === "update") {
        expected = !beforeOtherUpdates.has(previous)
      } else if (word === "into" || word === "table") {
        expected = true
      } else if (listEnds.has(word)) {
        inList = false
      }
    }
  }

  function readRelation(path: string[], frame: Frame, named: readonly string[]): void {
    reads += 1
    if (reads > maxReads) return
    const name = path[0] ?? ""
    const query = path.length === 1 && !named.includes(name) ? findNamedQuery(frame, name) : null
    if (query) {
      readFrame(query.body, [...named, name], false)
    } else {
      paths.push(path)
    }
  }

  readFrame(readPlace(tokenize(sql, dialect), [], dialect).frame, [], false)
  return paths
}
