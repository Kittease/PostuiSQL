// How the row level security of a table is written, for the interface and for the command line.
import type { Policy, RelationRef, RowSecurity } from "../core/catalog.ts"
import { quoteIdentifier } from "../core/quote.ts"
import { relationKey } from "./relations.ts"

/** Whether there is something to say of the row security of a table. */
export function hasRowSecurity({ enabled, policies }: RowSecurity): boolean {
  return enabled || policies.length > 0
}

/** Tells whether the policies of a table are applied, and to whom. */
export function describeRowSecurity({ enabled, forced }: RowSecurity): string {
  if (!enabled) {
    return "disabled: the policies are not applied"
  }
  return forced ? "enabled, forced on the owner too" : "enabled, except for the owner"
}

/** The conditions of a policy as SQL, each with its keyword. */
function conditionsOf({ using, check }: Policy): string[] {
  return [
    ...(using === null ? [] : [`USING (${using})`]),
    ...(check === null ? [] : [`WITH CHECK (${check})`]),
  ]
}

/** The conditions of a policy on one line. The server starts lines in the queries they contain. */
export function policyConditions(policy: Policy): string {
  return conditionsOf(policy)
    .join(" ")
    .replace(/\s*\n\s*/g, " ")
}

/** The statement that creates a policy, with a part on each line. */
export function policyStatement(relation: RelationRef, policy: Policy): string {
  const { schema, name } = relation
  const parts = [
    `CREATE POLICY ${quoteIdentifier(policy.name)} ON ${relationKey({ schema, name })}`,
    `AS ${policy.permissive ? "PERMISSIVE" : "RESTRICTIVE"}`,
    `FOR ${policy.command}`,
    `TO ${policy.roles.map(quoteIdentifier).join(", ")}`,
    ...conditionsOf(policy),
  ]
  return `${parts.join("\n  ")};`
}
