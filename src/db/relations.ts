// The tables around a table, following foreign keys in both directions.
import {
  type CatalogSnapshot,
  type ForeignKey,
  type Relation,
  type RelationRef,
  relationRef,
} from "../core/index.ts"
import { quoteIdentifier } from "../core/quote.ts"

/** A table of a `RelationGraph`. */
export interface RelationNode {
  readonly relation: Relation
  /**
   * Its column in the diagram: 0 for the centre, one less than the table that led here when that
   * one references it, one more when it is the one referencing. A table two steps away can so be
   * at 0 again, as `products` is around `orders`: both are referenced by `order_items`.
   */
  readonly level: number
  /** How many foreign keys away from the centre, 0 for the centre itself. */
  readonly distance: number
}

/** A table and its neighbours. */
export interface RelationGraph {
  /** The centre, then the others from the nearest to the farthest. */
  readonly nodes: readonly RelationNode[]
  /** Every foreign key between two of the nodes, or from one to itself. */
  readonly foreignKeys: readonly ForeignKey[]
}

/** Text that is the same for two references to the same relation, and only then. */
export function relationKey(relation: RelationRef): string {
  return `${quoteIdentifier(relation.schema)}.${quoteIdentifier(relation.name)}`
}

/**
 * Finds the tables at most `depth` foreign keys away from `center`, whatever the direction of
 * each. Returns null when the snapshot does not have `center`.
 */
export function relationGraph(
  snapshot: CatalogSnapshot,
  center: RelationRef,
  depth: number,
): RelationGraph | null {
  const relations = new Map<string, Relation>()
  for (const relation of snapshot.relations) {
    relations.set(relationKey(relationRef(relation)), relation)
  }
  const centerRelation = relations.get(relationKey(center))
  if (centerRelation === undefined) {
    return null
  }

  const outgoing = new Map<string, ForeignKey[]>()
  const incoming = new Map<string, ForeignKey[]>()
  for (const foreignKey of snapshot.foreignKeys) {
    append(outgoing, relationKey(foreignKey.from), foreignKey)
    append(incoming, relationKey(foreignKey.to), foreignKey)
  }

  const nodes: RelationNode[] = [{ relation: centerRelation, level: 0, distance: 0 }]
  const found = new Set([relationKey(center)])
  const add = (ref: RelationRef, level: number, distance: number) => {
    const key = relationKey(ref)
    const relation = relations.get(key)
    if (relation !== undefined && !found.has(key)) {
      found.add(key)
      nodes.push({ relation, level, distance })
    }
  }
  // The list grows while it is read: each table brings its own neighbours.
  for (let index = 0; index < nodes.length; index++) {
    const { relation, level, distance } = nodes[index] as RelationNode
    if (distance >= depth) {
      break
    }
    const key = relationKey(relationRef(relation))
    const references = outgoing.get(key) ?? []
    for (const { to } of inColumnOrder(relation, references, (item) => item.columns)) {
      add(to, level - 1, distance + 1)
    }
    const referrers = incoming.get(key) ?? []
    for (const { from } of inColumnOrder(relation, referrers, (item) => item.referencedColumns)) {
      add(from, level + 1, distance + 1)
    }
  }

  const foreignKeys = snapshot.foreignKeys.filter(
    ({ from, to }) => found.has(relationKey(from)) && found.has(relationKey(to)),
  )
  return { nodes, foreignKeys }
}

/**
 * Takes tables out of a graph, by their `relationKey`, and with them those that no longer have a
 * path to the centre. The centre stays.
 */
export function withoutRelations(
  graph: RelationGraph,
  removed: ReadonlySet<string>,
): RelationGraph {
  const neighbours = new Map<string, string[]>()
  for (const { from, to } of graph.foreignKeys) {
    const ends = [relationKey(from), relationKey(to)] as const
    append(neighbours, ends[0], ends[1])
    append(neighbours, ends[1], ends[0])
  }
  const reached = graph.nodes.slice(0, 1).map((node) => relationKey(relationRef(node.relation)))
  const kept = new Set(reached)
  for (let index = 0; index < reached.length; index++) {
    for (const key of neighbours.get(reached[index] as string) ?? []) {
      if (!kept.has(key) && !removed.has(key)) {
        kept.add(key)
        reached.push(key)
      }
    }
  }
  return {
    nodes: graph.nodes.filter((node) => kept.has(relationKey(relationRef(node.relation)))),
    foreignKeys: graph.foreignKeys.filter(
      ({ from, to }) => kept.has(relationKey(from)) && kept.has(relationKey(to)),
    ),
  }
}

/** Sorts foreign keys by the place in `relation` of the first of their columns, then by name. */
function inColumnOrder(
  relation: Relation,
  foreignKeys: readonly ForeignKey[],
  columnsOf: (foreignKey: ForeignKey) => readonly string[],
): ForeignKey[] {
  const place = (foreignKey: ForeignKey) =>
    relation.columns.findIndex((column) => column.name === columnsOf(foreignKey)[0])
  return [...foreignKeys].sort((a, b) => {
    const [first, second] = [relationKey(a.from) + a.name, relationKey(b.from) + b.name]
    return place(a) - place(b) || (first < second ? -1 : first > second ? 1 : 0)
  })
}

function append<T>(lists: Map<string, T[]>, key: string, item: T) {
  const list = lists.get(key)
  if (list === undefined) {
    lists.set(key, [item])
  } else {
    list.push(item)
  }
}
