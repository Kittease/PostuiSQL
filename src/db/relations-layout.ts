// Places the tables of a `RelationGraph` as boxes in columns, and the lines between them.
import { widthOf } from "tui"
import { type ForeignKey, type RelationRef, relationRef } from "../core/index.ts"
import {
  type RelationGraph,
  type RelationNode,
  relationKey,
  withoutRelations,
} from "./relations.ts"
import { drawRoutes, type Point, type Port, type Route } from "./routes.ts"

/** A column listed in a `RelationBox`. */
export interface ListedColumn {
  readonly name: string
  readonly primaryKey: boolean
  /** True when it is part of a foreign key of its table, drawn or not. */
  readonly foreignKey: boolean
}

/**
 * A table, as a box with a border of one cell.
 *
 * Inside, the row `y + 1 + index` is that of `listed[index]`. When there is one more row, it
 * tells that `hiddenColumns` more exist; the lines of columns that are not listed end there.
 */
export interface RelationBox {
  readonly relation: RelationRef
  /** The name, with the schema when it is not that of the centre. May need truncating. */
  readonly title: string
  /** 0 in the middle, negative on the left and positive on the right. */
  readonly level: number
  /** How many foreign keys away from the centre, 0 for the centre itself. */
  readonly distance: number
  readonly x: number
  readonly y: number
  readonly columns: number
  readonly rows: number
  /** In the order of the table. */
  readonly listed: readonly ListedColumn[]
  /** How many columns are not in `listed`. */
  readonly hiddenColumns: number
}

/** A horizontal or vertical line, both ends included. */
export interface Segment {
  readonly from: Point
  readonly to: Point
}

/**
 * A foreign key, as a line made of segments that follow each other.
 *
 * It starts beside the row of the first referencing column and ends beside that of the first
 * referenced one, where the arrow goes. Lines that share an end may share segments. Any other two
 * have a cell in common only where they cross.
 */
export interface RelationEdge {
  readonly foreignKey: ForeignKey
  readonly segments: readonly Segment[]
}

/** What to draw in an area whose first cell is 0, 0. */
export interface RelationsLayout {
  /** The centre first. Empty when the area is too small for a single box. */
  readonly boxes: readonly RelationBox[]
  readonly edges: readonly RelationEdge[]
  /** The tables of the graph that did not fit. */
  readonly hiddenRelations: readonly RelationRef[]
  /** The foreign keys between tables that are shown, for which there was no room for a line. */
  readonly hiddenForeignKeys: readonly ForeignKey[]
}

const minBoxWidth = 16
const maxBoxWidth = 30
/** Room for an arrow, a corner and some line on both sides. */
const minGap = 4
/** A crowded gap is not made wider than this at the expense of whole tables. */
const maxNeededGap = 7
const comfortableGap = 12
/** Free rows above the centre, when there are enough, for neighbours to start higher. */
const rowsAboveCenter = 2

/** A box before it has a place. */
interface Draft {
  readonly node: RelationNode
  readonly key: string
  readonly title: string
  readonly allColumns: readonly ListedColumn[]
  /** The names of the columns that a foreign key of the diagram uses. */
  readonly linked: ReadonlySet<string>
}

/** The tables of one level, and the space each one takes. */
interface Level {
  readonly level: number
  readonly drafts: readonly Draft[]
  /** The rows inside each box, or null when they cannot all fit. */
  readonly innerRows: readonly number[] | null
}

/**
 * Lays a graph out in an area.
 *
 * What a table references is on its left and what references it on its right, as far as cycles
 * allow. When the area is short, boxes first list fewer columns, then the farthest tables go. The
 * centre is the last to stay. An area of any height will do: a view that scrolls can ask for more
 * rows than it shows.
 *
 * Searching for the lines takes a few milliseconds, and up to a tenth of a second for a crowded
 * graph in a large area. Keep the result, and lay out again only when the graph or the area changes.
 */
export function layoutRelations(
  graph: RelationGraph,
  area: { readonly columns: number; readonly rows: number },
): RelationsLayout {
  const center = graph.nodes[0]
  if (center === undefined || area.rows < 3 || area.columns < minBoxWidth) {
    return {
      boxes: [],
      edges: [],
      hiddenRelations: graph.nodes.map((node) => relationRef(node.relation)),
      hiddenForeignKeys: [],
    }
  }
  const foreignColumns = foreignColumnsOf(graph)
  let shown = withoutExcess(graph, area.rows)
  for (;;) {
    const levels = levelsOf(shown, foreignColumns, area.rows)
    const widths = fitWidths(shown, levels, area.columns)
    const removed = widths === null ? farthestLevel(levels) : lastOfFullLevels(levels)
    if (removed.length > 0) {
      shown = withoutRelations(shown, new Set(removed.map((draft) => draft.key)))
      continue
    }
    const boxes = placeBoxes(shown, levels, widths ?? { boxes: [area.columns], gaps: [0, 0] }, area)
    const kept = new Set(shown.nodes.map((node) => relationKey(relationRef(node.relation))))
    const hidden = graph.nodes.filter((node) => !kept.has(relationKey(relationRef(node.relation))))
    return {
      boxes,
      ...drawEdges(shown, boxes, area),
      hiddenRelations: hidden.map((node) => relationRef(node.relation)),
    }
  }
}

/**
 * Takes out the last tables of each level that has more than the rows can hold, whatever their
 * boxes list. The loop of `layoutRelations` would remove them too, but one at a time: a table that
 * hundreds of others reference would take seconds.
 */
function withoutExcess(graph: RelationGraph, rows: number): RelationGraph {
  // A box has a border and one row at least, and a free row before the next one.
  const most = Math.max(1, Math.floor((rows + 1) / 4))
  const counts = new Map<number, number>()
  const removed = new Set<string>()
  for (const { relation, level } of graph.nodes) {
    const count = (counts.get(level) ?? 0) + 1
    counts.set(level, count)
    if (count > most) {
      removed.add(relationKey(relationRef(relation)))
    }
  }
  return removed.size === 0 ? graph : withoutRelations(graph, removed)
}

/** The names of the foreign key columns of each table, by its key. */
function foreignColumnsOf(graph: RelationGraph): Map<string, Set<string>> {
  const names = new Map<string, Set<string>>()
  for (const node of graph.nodes) {
    names.set(relationKey(relationRef(node.relation)), new Set())
  }
  for (const { from, columns } of graph.foreignKeys) {
    for (const column of columns) {
      names.get(relationKey(from))?.add(column)
    }
  }
  return names
}

/** Groups the tables by level, from left to right, and shares the rows of the area among them. */
function levelsOf(
  graph: RelationGraph,
  foreignColumns: ReadonlyMap<string, ReadonlySet<string>>,
  rows: number,
): Level[] {
  const linked = new Map<string, Set<string>>()
  for (const node of graph.nodes) {
    linked.set(relationKey(relationRef(node.relation)), new Set())
  }
  for (const { from, columns, to, referencedColumns } of graph.foreignKeys) {
    for (const column of columns) {
      linked.get(relationKey(from))?.add(column)
    }
    for (const column of referencedColumns) {
      linked.get(relationKey(to))?.add(column)
    }
  }
  const schema = graph.nodes[0]?.relation.schema
  const drafts = graph.nodes.map((node): Draft => {
    const { relation } = node
    const key = relationKey(relationRef(relation))
    const primary = new Set(relation.primaryKey?.columns ?? [])
    return {
      node,
      key,
      title: relation.schema === schema ? relation.name : `${relation.schema}.${relation.name}`,
      allColumns: relation.columns.map(({ name }) => ({
        name,
        primaryKey: primary.has(name),
        foreignKey: foreignColumns.get(key)?.has(name) ?? false,
      })),
      linked: linked.get(key) ?? new Set(),
    }
  })
  const numbers = [...new Set(graph.nodes.map((node) => node.level))].sort((a, b) => a - b)
  const groups = numbers.map((level) => drafts.filter((draft) => draft.node.level === level))
  const links = linksOf(graph)
  return numbers.map((level, index) => {
    const group = groups[index] ?? []
    // A line from one side of this level to the other needs a free row to pass.
    const lanes = countLines(links, ({ fromLevel, toLevel }) => {
      return Math.min(fromLevel, toLevel) < level && level < Math.max(fromLevel, toLevel)
    })
    return { level, drafts: group, innerRows: fitRows(group, rows, lanes) }
  })
}

/** Gives rows to the boxes of a level, taking from the tallest until they fit. */
function fitRows(drafts: readonly Draft[], rows: number, lanes: number): number[] | null {
  const alone = drafts.length === 1
  const innerRows: number[] = []
  const least: number[] = []
  for (const { node, allColumns, linked } of drafts) {
    const keys = allColumns.filter((column) => column.primaryKey || linked.has(column.name)).length
    const wanted = node.distance === 0 ? allColumns.length : Math.min(keys + 1, allColumns.length)
    innerRows.push(Math.max(1, wanted))
    const needed = node.distance === 0 ? linked.size + 1 : linked.size
    least.push(alone ? 1 : Math.max(1, Math.min(needed, wanted)))
  }
  const free = Math.max(drafts.length - 1, Math.min(lanes, rows - 3))
  let excess = innerRows.reduce((sum, inner) => sum + inner + 2, free) - rows
  while (excess > 0) {
    let tallest = -1
    innerRows.forEach((inner, index) => {
      if (inner > (least[index] ?? 1) && inner > (innerRows[tallest] ?? 0)) {
        tallest = index
      }
    })
    if (tallest === -1) {
      return null
    }
    innerRows[tallest] = (innerRows[tallest] ?? 1) - 1
    excess--
  }
  return innerRows
}

/** The columns of the area that each level takes, and the gaps before, between and after them. */
interface Widths {
  readonly boxes: readonly number[]
  readonly gaps: readonly number[]
}

/** Shares the columns of the area, or returns null when they are too few for these levels. */
function fitWidths(graph: RelationGraph, levels: readonly Level[], columns: number): Widths | null {
  const wanted = levels.map(({ drafts }) => Math.min(maxBoxWidth, widthOfBoxes(drafts)))
  const boxes = wanted.map((width) => Math.min(width, minBoxWidth))
  const links = linksOf(graph)
  // Each foreign key target needs a vertical line of its own, at worst.
  const wantedGaps = levels.slice(1).map((next, index) => {
    const level = levels[index]?.level ?? 0
    const lines = countLines(links, ({ fromLevel, toLevel }) =>
      fromLevel === toLevel
        ? fromLevel === level
        : Math.min(fromLevel, toLevel) <= level && next.level <= Math.max(fromLevel, toLevel),
    )
    return Math.max(minGap, lines + 2)
  })
  // Lines that go around the outermost boxes.
  const margin = (side: Port["side"], level: number | undefined) => {
    const lines = countLines(
      links,
      (link) =>
        (link.fromSide === side && link.fromLevel === level) ||
        (link.toSide === side && link.toLevel === level),
    )
    return lines === 0 ? 0 : lines + 1
  }
  wantedGaps.unshift(margin("left", levels[0]?.level))
  wantedGaps.push(margin("right", levels[levels.length - 1]?.level))
  const gaps = wantedGaps.map((gap) => Math.min(gap, maxNeededGap))
  const used = [...boxes, ...gaps].reduce((sum, size) => sum + size, 0)
  if (used > columns) {
    return null
  }
  let spare = grow(gaps, wantedGaps, columns - used)
  spare = grow(boxes, wanted, spare)
  const comfortable = gaps.map((gap, index) =>
    index === 0 || index === gaps.length - 1 ? gap : Math.max(gap, comfortableGap),
  )
  grow(gaps, comfortable, spare)
  return { boxes, gaps }
}

/** Adds to each size in turn up to its limit, and returns what is left of `spare`. */
function grow(sizes: number[], limits: readonly number[], spare: number): number {
  let left = spare
  for (let given = -1; given !== 0 && left > 0; ) {
    given = 0
    for (let index = 0; index < sizes.length && left > 0; index++) {
      const size = sizes[index] ?? 0
      if (size < (limits[index] ?? 0)) {
        sizes[index] = size + 1
        given++
        left--
      }
    }
  }
  return left
}

/** How many different ends have the links that match. */
function countLines(links: readonly Link[], matches: (link: Link) => boolean): number {
  return new Set(links.filter(matches).map((link) => link.end)).size
}

/** The width that shows every title, column name and key mark (`pk`, `fk`) in full. */
function widthOfBoxes(drafts: readonly Draft[]): number {
  let width = 0
  for (const { title, allColumns, linked, node } of drafts) {
    width = Math.max(width, widthOf(title) + 6)
    for (const { name, primaryKey, foreignKey } of allColumns) {
      if (node.distance === 0 || primaryKey || linked.has(name)) {
        width = Math.max(width, widthOf(name) + 4 + (primaryKey ? 3 : 0) + (foreignKey ? 3 : 0))
      }
    }
  }
  return Math.max(width, minBoxWidth)
}

/** What placing needs to know about a foreign key. */
interface Link {
  readonly fromLevel: number
  readonly toLevel: number
  /** The table and column it leads to. Links with the same end can share a line. */
  readonly end: string
  /** The sides of the boxes its line leaves from and arrives at. */
  readonly fromSide: Port["side"]
  readonly toSide: Port["side"]
}

/** Describes each foreign key of a graph, in the same order. */
function linksOf(graph: RelationGraph): Link[] {
  const levels = new Map<string, number>()
  for (const { relation, level } of graph.nodes) {
    levels.set(relationKey(relationRef(relation)), level)
  }
  const levelOf = (ref: RelationRef) => levels.get(relationKey(ref)) ?? 0
  const endOf = (ref: RelationRef, columns: readonly string[]) =>
    `${relationKey(ref)} ${columns[0] ?? ""}`

  const startSides = new Map<string, Port["side"]>()
  for (const { from, columns, to } of graph.foreignKeys) {
    const start = endOf(from, columns)
    if (!startSides.has(start)) {
      startSides.set(start, levelOf(from) > levelOf(to) ? "left" : "right")
    }
  }
  return graph.foreignKeys.map(({ from, columns, to, referencedColumns }) => {
    const [fromLevel, toLevel] = [levelOf(from), levelOf(to)]
    const end = endOf(to, referencedColumns)
    // Arrows leave one side free when a line starts from the column they lead to.
    const taken = startSides.get(end)
    const natural = fromLevel < toLevel ? "left" : "right"
    const isLoop = end === endOf(from, columns)
    return {
      fromLevel,
      toLevel,
      end,
      fromSide: startSides.get(endOf(from, columns)) ?? "left",
      toSide: taken === undefined || isLoop ? natural : taken === "left" ? "right" : "left",
    }
  })
}

/** The outermost level: the one with fewer tables when both sides go as far, else the right. */
function farthestLevel(levels: readonly Level[]): readonly Draft[] {
  const first = levels[0]?.drafts ?? []
  const last = levels[levels.length - 1]?.drafts ?? []
  const [low, high] = [-(first[0]?.node.level ?? 0), last[0]?.node.level ?? 0]
  if (low <= 0 && high <= 0) {
    return []
  }
  return low > high || (low === high && first.length < last.length) ? first : last
}

/** The farthest table of each level whose tables do not all fit. Never the centre. */
function lastOfFullLevels(levels: readonly Level[]): Draft[] {
  const removed: Draft[] = []
  for (const { drafts, innerRows } of levels) {
    const last = drafts[drafts.length - 1]
    if (innerRows === null && last !== undefined && last.node.distance > 0) {
      removed.push(last)
    }
  }
  return removed
}

/** Chooses the columns that a box lists in `inner` rows: the linked ones, the key, the others. */
function listColumns({ allColumns, linked }: Draft, inner: number): readonly ListedColumn[] {
  if (allColumns.length <= inner) {
    return allColumns
  }
  // One row is kept to tell that there are more, unless the linked columns fill them all.
  const room = linked.size === inner ? inner : inner - 1
  const isLinked = (column: ListedColumn) => linked.has(column.name)
  const chosen = [
    ...allColumns.filter(isLinked),
    ...allColumns.filter((column) => !isLinked(column) && column.primaryKey),
    ...allColumns.filter((column) => !isLinked(column) && !column.primaryKey),
  ].slice(0, room)
  const names = new Set(chosen.map((column) => column.name))
  return allColumns.filter((column) => names.has(column.name))
}

/** The row of a column inside a box, from its top border. */
function rowOf(listed: readonly ListedColumn[], name: string | undefined): number {
  const index = listed.findIndex((column) => column.name === name)
  return 1 + (index === -1 ? listed.length : index)
}

/** Gives every box its place, each as close as possible to the height of the table it is linked to. */
function placeBoxes(
  graph: RelationGraph,
  levels: readonly Level[],
  widths: Widths,
  area: { readonly columns: number; readonly rows: number },
): RelationBox[] {
  const total = [...widths.boxes, ...widths.gaps].reduce((sum, size) => sum + size, 0)
  let x = Math.floor((area.columns - total) / 2)
  const lefts = widths.boxes.map((width, index) => {
    const start = x + (widths.gaps[index] ?? 0)
    x = start + width
    return start
  })
  const middle = levels.findIndex(({ drafts }) => drafts[0]?.node.distance === 0)
  const placed = new Map<string, RelationBox>()

  /** The row that makes the first line towards the level at `inner` a straight one. */
  const aligned = (key: string, listed: readonly ListedColumn[], inner: number): number => {
    for (const { from, columns, to, referencedColumns } of graph.foreignKeys) {
      const [fromKey, toKey] = [relationKey(from), relationKey(to)]
      if (fromKey !== key && toKey !== key) {
        continue
      }
      const box = placed.get(fromKey === key ? toKey : fromKey)
      if (box !== undefined && box.x === lefts[inner]) {
        const [own, other] =
          fromKey === key ? [columns, referencedColumns] : [referencedColumns, columns]
        return box.y + rowOf(box.listed, other[0]) - rowOf(listed, own[0])
      }
    }
    return 0
  }

  const outwards = levels
    .map((_, index) => index)
    .sort((a, b) => Math.abs(a - middle) - Math.abs(b - middle))
  for (const index of outwards) {
    const level = levels[index] as Level
    const inner = index + Math.sign(middle - index)
    const items = level.drafts.map((draft, position) => {
      const rows = level.innerRows?.[position] ?? 1
      const listed = listColumns(draft, rows)
      const isCenter = draft.node.distance === 0
      const y = isCenter ? rowsAboveCenter : aligned(draft.key, listed, inner)
      return { draft, rows: rows + 2, listed, y, isCenter }
    })
    if (index === middle) {
      // Its other tables have no line to it that leads straight: they go under the centre.
      for (const item of items) {
        item.y = item.isCenter ? item.y : 0
      }
    } else {
      items.sort((a, b) => a.y - b.y)
    }
    let free = 0
    for (const item of items) {
      item.y = Math.max(item.y, free)
      free = item.y + item.rows + 1
    }
    let end = area.rows
    for (const item of [...items].reverse()) {
      item.y = Math.min(item.y, end - item.rows)
      end = item.y - 1
    }
    for (const { draft, rows, listed, y } of items) {
      placed.set(draft.key, {
        relation: relationRef(draft.node.relation),
        title: draft.title,
        level: draft.node.level,
        distance: draft.node.distance,
        x: lefts[index] ?? 0,
        y,
        columns: widths.boxes[index] ?? minBoxWidth,
        rows,
        listed,
        hiddenColumns: draft.allColumns.length - listed.length,
      })
    }
  }
  const boxes = graph.nodes.map(
    (node) => placed.get(relationKey(relationRef(node.relation))) as RelationBox,
  )
  const top = Math.min(...boxes.map((box) => box.y))
  return boxes.map((box) => ({ ...box, y: box.y - top }))
}

/** Draws the foreign keys between boxes that have their place. */
function drawEdges(
  graph: RelationGraph,
  boxes: readonly RelationBox[],
  area: { readonly columns: number; readonly rows: number },
): Pick<RelationsLayout, "edges" | "hiddenForeignKeys"> {
  const indexes = new Map<string, number>()
  boxes.forEach((box, index) => {
    indexes.set(relationKey(box.relation), index)
  })
  const portOf = (ref: RelationRef, columns: readonly string[], side: Port["side"]): Port => {
    const index = indexes.get(relationKey(ref)) ?? 0
    const box = boxes[index] as RelationBox
    return { box: index, y: box.y + rowOf(box.listed, columns[0]), side }
  }
  const links = linksOf(graph)
  const routes = graph.foreignKeys.map(({ from, columns, to, referencedColumns }, index): Route => {
    const { fromSide, toSide } = links[index] as Link
    return { from: portOf(from, columns, fromSide), to: portOf(to, referencedColumns, toSide) }
  })
  const edges: RelationEdge[] = []
  const hiddenForeignKeys: ForeignKey[] = []
  const places = boxes.map(({ x, y, columns, rows }) => ({ x, y, columns, rows }))
  drawRoutes(area, places, routes).forEach((points, index) => {
    const foreignKey = graph.foreignKeys[index] as ForeignKey
    if (points === null) {
      hiddenForeignKeys.push(foreignKey)
      return
    }
    const segments = points
      .slice(1)
      .map((to, position): Segment => ({ from: points[position] as Point, to }))
    edges.push({ foreignKey, segments })
  })
  return { edges, hiddenForeignKeys }
}
