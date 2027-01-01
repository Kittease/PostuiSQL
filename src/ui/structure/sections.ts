// What the Structure tab lists: a section for each part of a table, or the columns of a result.
// Each section is a small table, whose titles are the header of the list.
import { widthOf } from "tui"
import {
  type Column,
  type Dialect,
  type Engine,
  type Field,
  type ForeignKey,
  hasRowSecurity,
  type Index,
  type Relation,
  type RelationDetail,
  type RelationRef,
  type Trigger,
  type TypeRegistry,
  visible,
} from "../../core/index.ts"
import type { RelationForeignKeys } from "../../db/catalog.ts"
import { relationKey } from "../../db/relations.ts"
import type { ListItem } from "../components/list.ts"
import { fieldTypeName, shortTypeName } from "./type-names.ts"

/** The colour of a cell, as a token of the theme. */
export type CellTone = "text" | "muted" | "focus"

/** A column of a section. */
export interface SectionColumn {
  readonly title: string
  readonly tone: CellTone
  readonly width: number
}

/** A text that needs more than a row. */
export interface WholeText {
  readonly title: string
  readonly text: string
}

/** A row of a section. */
export interface StructureRow {
  /** As they are drawn, one for each column. */
  readonly cells: readonly string[]
  readonly columns: readonly SectionColumn[]
  /** The table at the other end of a foreign key, or null for anything else. */
  readonly target: RelationRef | null
  /** All there is to read when the cells do not say it, or null. */
  readonly whole: WholeText | null
}

/** The content of the list. */
export interface StructureLayout {
  readonly items: readonly ListItem[]
  /** What each item has, in the same order: null for the titles of a section. */
  readonly rows: readonly (StructureRow | null)[]
}

/** A column before its width is known. */
interface Heading {
  readonly title: string
  readonly tone: CellTone
}

/** A row before it is laid out. */
interface Entry {
  /** Unique in its section. */
  readonly id: string
  readonly cells: readonly string[]
  readonly target: RelationRef | null
  readonly whole: WholeText | null
}

interface Section {
  readonly id: string
  readonly headings: readonly Heading[]
  readonly entries: readonly Entry[]
}

/** The empty columns between two cells. */
export const cellGap = 2

/** The widest a cell gets when others follow it. The name of anything in PostgreSQL fits. */
const maxCellWidth = 64

/** How far the rows are from the edge, as `drawList` moves the items of depth 1. */
const rowIndent = 2

function heading(title: string, tone: CellTone = "text"): Heading {
  return { title, tone }
}

function namesOf(columns: readonly string[], dialect: Dialect): string {
  return columns.map((name) => dialect.quoteIdentifier(name)).join(", ")
}

/** Lays out sections one below the other. One without entries says so. */
function layOut(sections: readonly Section[]): StructureLayout {
  const items: ListItem[] = []
  const rows: (StructureRow | null)[] = []
  for (const { id, headings, entries } of sections) {
    const lines =
      entries.length > 0
        ? entries.map(({ id: entry, cells, target, whole }) => ({
            id: entry,
            cells: cells.map(visible),
            target,
            whole,
          }))
        : [
            {
              id: "none",
              cells: ["none", ...headings.slice(1).map(() => "")],
              target: null,
              whole: null,
            },
          ]
    // A column that is empty in every row only takes room.
    const used = headings
      .map((_, index) => index)
      .filter((index) => lines.some(({ cells }) => (cells[index] ?? "") !== ""))
    const columns = used.map((index): SectionColumn => {
      const { title, tone } = headings[index] ?? heading("")
      const widest = Math.max(...lines.map(({ cells }) => widthOf(cells[index] ?? "")))
      return {
        title,
        tone: entries.length === 0 ? "muted" : tone,
        width: Math.min(maxCellWidth, Math.max(widthOf(title), widest)),
      }
    })
    const titles = columns.map(({ title, width }, index) =>
      title.padEnd(width + cellGap + (index === 0 ? rowIndent : 0)),
    )
    items.push({ id, label: titles.join("").trimEnd(), kind: "header", depth: 0 })
    rows.push(null)
    for (const { id: entry, cells, target, whole } of lines) {
      const shown = used.map((index) => cells[index] ?? "")
      // The search looks in the whole row.
      const label = shown.filter((cell) => cell !== "").join("  ")
      items.push({ id: `${id}:${entry}`, label, kind: "item", depth: 1 })
      rows.push({ cells: shown, columns, target, whole })
    }
  }
  return { items, rows }
}

/** What fills a column when a row does not give it. */
function defaultOf({ defaultValue, identity, generated }: Column): string {
  if (identity !== null) {
    return identity === "always" ? "always as identity" : "by default as identity"
  }
  return generated ? "generated" : (defaultValue ?? "")
}

/** The keys a column belongs to. A unique key counts when it has no other column. */
function keysOf({ name }: Column, relation: Relation, outgoing: readonly ForeignKey[]): string {
  const isAlone = (columns: readonly string[]) => columns.length === 1 && columns.includes(name)
  return [
    ...(relation.primaryKey?.columns.includes(name) === true ? ["pk"] : []),
    ...(outgoing.some(({ columns }) => columns.includes(name)) ? ["fk"] : []),
    ...(relation.uniqueKeys.some(({ columns }) => isAlone(columns)) ? ["unique"] : []),
  ].join(" ")
}

function columnsSection(relation: Relation, outgoing: readonly ForeignKey[]): Section {
  return {
    id: "columns",
    headings: [
      heading("Column"),
      heading("Key", "focus"),
      heading("Type", "muted"),
      heading("Null", "muted"),
      heading("Default", "muted"),
    ],
    entries: relation.columns.map((column) => ({
      id: column.name,
      cells: [
        column.name,
        keysOf(column, relation, outgoing),
        shortTypeName(column.typeName),
        column.nullable ? "yes" : "no",
        defaultOf(column),
      ],
      target: null,
      whole: null,
    })),
  }
}

/** What follows `USING` in the statement of an index: its method, its keys and its condition. */
function indexDefinition(index: Index, dialect: Dialect): string {
  const { definition, method, keys, condition = null } = index
  const start = `${dialect.quoteIdentifier(method)} (`
  const at = definition.indexOf(` USING ${start}`)
  const rows = condition === null ? "" : ` WHERE ${condition}`
  return at < 0 ? `${start}${keys.join(", ")})${rows}` : definition.slice(at + " USING ".length)
}

function indexesSection({ indexes }: RelationDetail, dialect: Dialect): Section {
  return {
    id: "indexes",
    headings: [heading("Index"), heading("Kind", "focus"), heading("Definition", "muted")],
    entries: indexes.map((index) => ({
      id: index.name,
      cells: [
        index.name,
        index.primary ? "primary" : index.unique ? "unique" : "",
        indexDefinition(index, dialect),
      ],
      target: null,
      whole: null,
    })),
  }
}

function constraintsSection(
  relation: Relation,
  { checks }: RelationDetail,
  dialect: Dialect,
): Section {
  const { primaryKey, uniqueKeys } = relation
  const entry = (name: string, definition: string): Entry => ({
    id: name,
    cells: [name, definition],
    target: null,
    whole: null,
  })
  return {
    id: "constraints",
    headings: [heading("Constraint"), heading("Definition", "muted")],
    entries: [
      ...(primaryKey === null
        ? []
        : [entry(primaryKey.name, `PRIMARY KEY (${namesOf(primaryKey.columns, dialect)})`)]),
      ...uniqueKeys.map(({ name, columns }) =>
        entry(name, `UNIQUE (${namesOf(columns, dialect)})`),
      ),
      ...checks.map(({ name, definition }) => entry(name, definition)),
    ],
  }
}

/** Names the table at the other end of a foreign key, without its schema when it is the same. */
function tableName(relation: RelationRef, from: string, dialect: Dialect): string {
  const { schema, name } = relation
  return schema === from ? dialect.quoteIdentifier(name) : dialect.relationName({ schema, name })
}

function changesOf({ onDelete, onUpdate }: ForeignKey): string {
  return [
    ...(onDelete === "no-action" ? [] : [`delete: ${onDelete.replace("-", " ")}`]),
    ...(onUpdate === "no-action" ? [] : [`update: ${onUpdate.replace("-", " ")}`]),
  ].join(", ")
}

function outgoingSection(schema: string, keys: readonly ForeignKey[], dialect: Dialect): Section {
  return {
    id: "foreign-keys",
    headings: [
      heading("Foreign key"),
      heading("References", "focus"),
      heading("Rule", "muted"),
      heading("Name", "muted"),
    ],
    entries: keys.map((key) => ({
      id: key.name,
      cells: [
        namesOf(key.columns, dialect),
        `→ ${tableName(key.to, schema, dialect)} (${namesOf(key.referencedColumns, dialect)})`,
        changesOf(key),
        key.name,
      ],
      target: { schema: key.to.schema, name: key.to.name },
      whole: null,
    })),
  }
}

function incomingSection(schema: string, keys: readonly ForeignKey[], dialect: Dialect): Section {
  return {
    id: "referenced-by",
    headings: [
      heading("Referenced by", "focus"),
      heading("Column"),
      heading("Rule", "muted"),
      heading("Name", "muted"),
    ],
    entries: keys.map((key) => ({
      // The name of a constraint is only unique in its table.
      id: `${relationKey({ schema: key.from.schema, name: key.from.name })}:${key.name}`,
      cells: [
        `← ${tableName(key.from, schema, dialect)} (${namesOf(key.columns, dialect)})`,
        namesOf(key.referencedColumns, dialect),
        changesOf(key),
        key.name,
      ],
      target: { schema: key.from.schema, name: key.from.name },
      whole: null,
    })),
  }
}

/** What follows the name in the statement of a trigger: when it runs, and what. */
function triggerDefinition({ name, definition }: Trigger, dialect: Dialect): string {
  const start = `TRIGGER ${dialect.quoteIdentifier(name)} `
  const at = definition.indexOf(start)
  return at < 0 ? definition : definition.slice(at + start.length)
}

function triggersSection({ triggers }: RelationDetail, dialect: Dialect): Section {
  return {
    id: "triggers",
    headings: [heading("Trigger"), heading("State", "muted"), heading("Definition", "muted")],
    entries: triggers.map((trigger) => ({
      id: trigger.name,
      cells: [
        trigger.name,
        trigger.enabled ? "enabled" : "disabled",
        triggerDefinition(trigger, dialect),
      ],
      target: null,
      whole: null,
    })),
  }
}

/** The row security of a table and its policies. Nothing for a table that does not use them. */
function policySections({ schema, name, rowSecurity }: Relation, engine: Engine): Section[] {
  const { dialect, rowSecurity: texts } = engine
  if (texts === null || !hasRowSecurity(rowSecurity)) {
    return []
  }
  const state = texts.state(rowSecurity)
  return [
    {
      id: "row-security",
      headings: [heading("Row security")],
      entries: [{ id: "state", cells: [state], target: null, whole: null }],
    },
    {
      id: "policies",
      headings: [
        heading("Policy"),
        heading("Kind", "focus"),
        heading("Command", "muted"),
        heading("Roles", "muted"),
        heading("Definition", "muted"),
      ],
      entries: rowSecurity.policies.map((policy) => ({
        id: policy.name,
        cells: [
          policy.name,
          policy.permissive ? "permissive" : "restrictive",
          policy.command,
          namesOf(policy.roles, dialect),
          texts.conditions(policy),
        ],
        target: null,
        whole: { title: `policy ${policy.name}`, text: texts.statement({ schema, name }, policy) },
      })),
    },
  ]
}

/** Lists how a table is made. For a view, what it does not have is left out. */
export function relationLayout(
  relation: Relation,
  detail: RelationDetail,
  { outgoing, incoming }: RelationForeignKeys,
  engine: Engine,
): StructureLayout {
  const { dialect } = engine
  const { schema, kind } = relation
  const sections = [
    columnsSection(relation, outgoing),
    indexesSection(detail, dialect),
    constraintsSection(relation, detail, dialect),
    outgoingSection(schema, outgoing, dialect),
    incomingSection(schema, incoming, dialect),
    triggersSection(detail, dialect),
    ...policySections(relation, engine),
  ]
  const isView = kind === "view" || kind === "materialized-view"
  return layOut(isView ? sections.filter(({ entries }) => entries.length > 0) : sections)
}

/** Lists the columns of a result. Two of them can have the same name. */
export function resultLayout(fields: readonly Field[], types: TypeRegistry): StructureLayout {
  return layOut([
    {
      id: "columns",
      headings: [heading("Column"), heading("Type", "muted")],
      entries: fields.map((field, index) => ({
        id: String(index),
        cells: [field.name, fieldTypeName(field, types)],
        target: null,
        whole: null,
      })),
    },
  ])
}
