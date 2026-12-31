import type {
  CatalogSnapshot,
  ForeignKey,
  Index,
  Key,
  Policy,
  Relation,
  Column as RelationColumn,
  RowSecurity,
} from "../../core/index.ts"
import { relationRef, visible } from "../../core/index.ts"
import { foreignKeysOf, type RelationForeignKeys, withoutSystemSchemas } from "../../db/catalog.ts"
import { hasRowSecurity } from "../../db/policies.ts"
import { relationKey } from "../../db/relations.ts"
import type { Column, Row } from "../../io/rows.ts"
import type { CommandContext } from "../context.ts"
import type { Command } from "../definition.ts"
import { usageError } from "../errors.ts"
import { findProfile, withConnection } from "../profile.ts"
import { findRelation } from "../relation.ts"
import { integerOid, jsonOid, textColumns } from "../rows.ts"
import { printSection } from "../sections.ts"
import { closest } from "../suggest.ts"

const profileArgument = { name: "profile", description: "The name of a saved profile" }

/** What the rows of both commands start with. */
const relationOutput = [
  { name: "schema", description: "The schema it is in" },
  { name: "name", description: "Its name, without quotes" },
  {
    name: "kind",
    description: "table, partitioned-table, foreign-table, view or materialized-view",
  },
  {
    name: "estimated_rows",
    description: "The estimate of the planner, or null when there is none, as for a view",
  },
]

const relationColumns: readonly Column[] = [
  ...textColumns("schema", "name", "kind"),
  { name: "estimated_rows", typeOid: integerOid },
]

function relationRow({ schema, name, kind, estimatedRows }: Relation): Row {
  return [schema, name, kind, estimatedRows === null ? null : String(estimatedRows)]
}

/** `postuisql schema list`: the tables and views that a query can name. */
const schemaListCommand: Command = {
  name: "schema list",
  summary: "List the tables and views of a database",
  arguments: [profileArgument],
  flags: [
    {
      name: "schema",
      value: "name",
      description: "Only this schema. The schemas of PostgreSQL are only listed when named here",
    },
  ],
  output: relationOutput,
  examples: [
    {
      command: "postuisql schema list shop --schema audit --format json",
      stdout: '[{"schema":"audit","name":"events","kind":"table","estimated_rows":1000000}]',
    },
  ],
  run: async (context) => {
    const profile = await findProfile(context, context.input.required("profile"))
    await withConnection(context, profile, async (connection) => {
      const snapshot = await context.services.catalog.snapshot(connection)
      const relations = relationsIn(snapshot, context.input.text("schema"))
      const rows = context.rows(relationColumns)
      for (const relation of relations) {
        await rows.row(relationRow(relation))
      }
      await rows.end()
    })
  },
}

function relationsIn(snapshot: CatalogSnapshot, schema: string | undefined): readonly Relation[] {
  const listed = withoutSystemSchemas(snapshot)
  if (schema === undefined) {
    return listed.relations
  }
  if (snapshot.schemas.some((each) => each.name === schema)) {
    return snapshot.relations.filter((relation) => relation.schema === schema)
  }
  const names = listed.schemas.map((each) => each.name)
  const match = closest(schema, names)
  const hint = match === undefined ? "" : ` Did you mean "${match}"?`
  throw usageError(
    `There is no schema "${schema}" in the database "${snapshot.database}".${hint} Available schemas: ${names.join(", ")}.`,
  )
}

/** Everything `schema show` prints about a relation. */
interface Description {
  readonly relation: Relation
  readonly foreignKeys: RelationForeignKeys
  readonly indexes: readonly Index[]
}

/** `postuisql schema show`: what is needed to query a table and to join it with others. */
const schemaShowCommand: Command = {
  name: "schema show",
  summary: "Show the columns, keys, foreign keys, indexes and policies of a table or a view",
  arguments: [
    profileArgument,
    {
      name: "[schema.]table",
      description:
        "The table or view. Without a schema, the search path decides. A name with a dot goes between double quotes",
    },
  ],
  output: [
    ...relationOutput,
    {
      name: "columns",
      description: "List of: name, type, nullable, default, identity, generated",
    },
    { name: "primary_key", description: "name, columns; or null when there is none" },
    { name: "unique_keys", description: "The unique constraints. List of: name, columns" },
    {
      name: "foreign_keys",
      description:
        "The references to other tables. List of: name, columns, to_schema, to_table, to_columns, on_update, on_delete",
    },
    {
      name: "referenced_by",
      description:
        "The references from other tables. List of: name, columns, from_schema, from_table, from_columns, on_update, on_delete",
    },
    {
      name: "indexes",
      description: "List of: name, keys, unique, primary, method, definition",
    },
    {
      name: "row_security",
      description:
        "enabled, forced. The policies are only applied when enabled, and to the owner of the table when forced too",
    },
    {
      name: "policies",
      description:
        "The row level security policies. List of: name, command, permissive, roles, using, with_check",
    },
  ],
  examples: [
    {
      command: "postuisql schema show shop order_line_returns --format json",
      stdout:
        '[{"schema":"public","name":"order_line_returns","kind":"table","estimated_rows":200,"columns":[{"name":"id","type":"bigint","nullable":false,"default":null,"identity":"by-default","generated":false},{"name":"order_id","type":"bigint","nullable":false,"default":null,"identity":null,"generated":false},{"name":"line_number","type":"integer","nullable":false,"default":null,"identity":null,"generated":false},{"name":"reason","type":"text","nullable":true,"default":null,"identity":null,"generated":false},{"name":"returned_at","type":"timestamp with time zone","nullable":false,"default":null,"identity":null,"generated":false}],"primary_key":{"name":"order_line_returns_pkey","columns":["id"]},"unique_keys":[],"foreign_keys":[{"name":"order_line_returns_order_id_line_number_fkey","columns":["order_id","line_number"],"to_schema":"public","to_table":"order_lines","to_columns":["order_id","line_number"],"on_update":"no-action","on_delete":"no-action"}],"referenced_by":[],"indexes":[{"name":"order_line_returns_pkey","keys":["id"],"unique":true,"primary":true,"method":"btree","definition":"CREATE UNIQUE INDEX order_line_returns_pkey ON public.order_line_returns USING btree (id)"}],"row_security":{"enabled":false,"forced":false},"policies":[]}]',
    },
  ],
  run: async (context) => {
    const profile = await findProfile(context, context.input.required("profile"))
    await withConnection(context, profile, async (connection) => {
      const { catalog } = context.services
      const snapshot = await catalog.snapshot(connection)
      const relation = findRelation(snapshot, context.input.required("[schema.]table"))
      const ref = relationRef(relation)
      const { indexes } = await catalog.detail(connection, ref)
      const foreignKeys = foreignKeysOf(snapshot, ref)
      if (context.format === "table") {
        await printSections(context, { relation, foreignKeys, indexes })
      } else {
        await printRow(context, { relation, foreignKeys, indexes })
      }
    })
  },
}

/** Prints one row, whose lists are JSON. */
async function printRow(context: CommandContext, description: Description): Promise<void> {
  const { relation, foreignKeys, indexes } = description
  const { primaryKey } = relation
  const lists = [
    "columns",
    "primary_key",
    "unique_keys",
    "foreign_keys",
    "referenced_by",
    "indexes",
    "row_security",
    "policies",
  ]
  const rows = context.rows([
    ...relationColumns,
    ...lists.map((name): Column => ({ name, typeOid: jsonOid })),
  ])
  await rows.row([
    ...relationRow(relation),
    jsonList(relation.columns.map(columnJson)),
    primaryKey === null ? null : keyJson(primaryKey),
    jsonList(relation.uniqueKeys.map(keyJson)),
    jsonList(foreignKeys.outgoing.map(outgoingJson)),
    jsonList(foreignKeys.incoming.map(incomingJson)),
    jsonList(indexes.map(indexJson)),
    rowSecurityJson(relation.rowSecurity),
    jsonList(relation.rowSecurity.policies.map(policyJson)),
  ])
  await rows.end()
}

function jsonList(items: readonly string[]): string {
  return `[${items.join(",")}]`
}

function columnJson(column: RelationColumn): string {
  return JSON.stringify({
    name: column.name,
    type: column.typeName,
    nullable: column.nullable,
    default: column.defaultValue,
    identity: column.identity,
    generated: column.generated,
  })
}

function keyJson(key: Key): string {
  return JSON.stringify({ name: key.name, columns: key.columns })
}

function outgoingJson(key: ForeignKey): string {
  return JSON.stringify({
    name: key.name,
    columns: key.columns,
    to_schema: key.to.schema,
    to_table: key.to.name,
    to_columns: key.referencedColumns,
    on_update: key.onUpdate,
    on_delete: key.onDelete,
  })
}

function incomingJson(key: ForeignKey): string {
  return JSON.stringify({
    name: key.name,
    columns: key.referencedColumns,
    from_schema: key.from.schema,
    from_table: key.from.name,
    from_columns: key.columns,
    on_update: key.onUpdate,
    on_delete: key.onDelete,
  })
}

function indexJson(index: Index): string {
  return JSON.stringify({
    name: index.name,
    keys: index.keys,
    unique: index.unique,
    primary: index.primary,
    method: index.method,
    definition: index.definition,
  })
}

function rowSecurityJson({ enabled, forced }: RowSecurity): string {
  return JSON.stringify({ enabled, forced })
}

function policyJson(policy: Policy): string {
  return JSON.stringify({
    name: policy.name,
    command: policy.command,
    permissive: policy.permissive,
    roles: policy.roles,
    using: policy.using,
    with_check: policy.check,
  })
}

/** Prints a heading, then a small table for each kind of thing that the relation has. */
async function printSections(context: CommandContext, description: Description): Promise<void> {
  const { relation, foreignKeys, indexes } = description
  const { primaryKey, estimatedRows, rowSecurity } = relation
  const size = estimatedRows === null ? "" : `, about ${estimatedRows} rows`
  await context.print(visible(`${relationKey(relationRef(relation))} (${relation.kind}${size})`))
  await context.print("\n")

  await printSection(
    context,
    "Columns",
    ["name", "type", "nullable", "default", "notes"],
    relation.columns.map(
      (column): Row => [
        column.name,
        column.typeName,
        yesOrNo(column.nullable),
        column.defaultValue ?? "",
        notesOn(column),
      ],
    ),
  )
  const keys = relation.uniqueKeys.map((key): Row => ["unique", key.name, key.columns.join(", ")])
  if (primaryKey !== null) {
    keys.unshift(["primary", primaryKey.name, primaryKey.columns.join(", ")])
  }
  await printSection(context, "Keys", ["kind", "name", "columns"], keys)
  await printSection(
    context,
    "Foreign keys",
    ["columns", "references", "on update", "on delete", "name"],
    foreignKeys.outgoing.map(
      (key): Row => [
        key.columns.join(", "),
        `${relationKey(key.to)} (${key.referencedColumns.join(", ")})`,
        key.onUpdate,
        key.onDelete,
        key.name,
      ],
    ),
  )
  await printSection(
    context,
    "Referenced by",
    ["columns", "from", "on update", "on delete", "name"],
    foreignKeys.incoming.map(
      (key): Row => [
        key.referencedColumns.join(", "),
        `${relationKey(key.from)} (${key.columns.join(", ")})`,
        key.onUpdate,
        key.onDelete,
        key.name,
      ],
    ),
  )
  await printSection(
    context,
    "Indexes",
    ["name", "unique", "definition"],
    indexes.map((index): Row => [index.name, yesOrNo(index.unique), index.definition]),
  )
  const state: Row = [yesOrNo(rowSecurity.enabled), yesOrNo(rowSecurity.forced)]
  const states = hasRowSecurity(rowSecurity) ? [state] : []
  await printSection(context, "Row security", ["enabled", "forced on the owner"], states)
  await printSection(
    context,
    "Policies",
    ["name", "command", "kind", "roles", "using", "with check"],
    rowSecurity.policies.map(
      (policy): Row => [
        policy.name,
        policy.command,
        policy.permissive ? "permissive" : "restrictive",
        policy.roles.join(", "),
        policy.using ?? "",
        policy.check ?? "",
      ],
    ),
  )
}

function yesOrNo(value: boolean): string {
  return value ? "yes" : "no"
}

function notesOn(column: RelationColumn): string {
  if (column.generated) {
    return "generated"
  }
  return column.identity === null ? "" : `identity ${column.identity}`
}

/** The commands about the tables of a database. */
export const schemaCommands: readonly Command[] = [schemaListCommand, schemaShowCommand]
