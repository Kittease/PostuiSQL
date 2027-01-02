// Which tables a change of MySQL or MariaDB waits for. It is not only the one that changes, and the
// server does not tell which one another session held.
import type { NewConstraint, StructureChange, TableParts } from "../../core/index.ts"
import type { CatalogSource } from "./catalog-texts.ts"

/** More names than this would hide what the sentence says. */
const mostNames = 3

/** The constraints that a change adds. */
function addedBy(change: StructureChange): readonly NewConstraint[] {
  switch (change.kind) {
    case "create-table":
      return change.constraints
    case "add-constraint":
      return [change.constraint]
    default:
      return []
  }
}

/** Whether a change is about the foreign keys of its table, or about the name that they have for it. */
function changesKeys(change: StructureChange): boolean {
  switch (change.kind) {
    case "rename-table":
    case "drop-table":
      return true
    case "add-constraint":
      return change.constraint.kind === "foreign-key"
    case "drop-constraint":
      return change.of === "foreign-key"
    default:
      return false
  }
}

/**
 * Whether InnoDB itself can make a change wait, which `lock_wait_timeout` does not limit: MariaDB locks
 * the tables that reference the one that changes there, and not where it locks the others.
 */
export function waitsInInnodb(
  change: StructureChange,
  table: TableParts | null,
  { dialect, isMariaDb }: CatalogSource,
): boolean {
  const name = dialect.relationName(change.relation)
  const keys = table?.foreignKeys ?? []
  return isMariaDb && keys.some(({ from }) => dialect.relationName(from) !== name)
}

/**
 * What to say when a change waited too long: a sentence with the tables that it needed. Null for a new
 * table that references none.
 *
 * Any change also needs the tables that reference the one that changes. MySQL needs those that it
 * references when its foreign keys are concerned, and MariaDB whatever the change. On MariaDB, a
 * session only holds these other tables once it wrote in them.
 */
export function inUseOf(
  change: StructureChange,
  table: TableParts | null,
  { dialect, isMariaDb }: CatalogSource,
): string | null {
  const { relationName } = dialect
  const name = relationName(change.relation)
  const linked = new Set<string>()
  for (const constraint of addedBy(change)) {
    if (constraint.kind === "foreign-key") {
      linked.add(relationName(constraint.to))
    }
  }
  const needsReferenced = isMariaDb || changesKeys(change)
  for (const { from, to } of table?.foreignKeys ?? []) {
    if (relationName(from) !== name) {
      linked.add(relationName(from))
    } else if (needsReferenced) {
      linked.add(relationName(to))
    }
  }
  // A table can reference itself.
  linked.delete(name)
  const names = change.kind === "create-table" ? [...linked] : [name, ...linked]
  if (names.length === 0) {
    return null
  }
  return names.length <= mostNames || change.kind === "create-table"
    ? `${names.join(" or ")} is used by another session.`
    : `${name} or one of the ${linked.size} tables that a foreign key links to it is used by another session.`
}
