// Reads plans in the tests of the engines.
import type { PlanNode } from "../../src/core/plan.ts"

/** Every node from top to bottom. */
export function nodesOf(node: PlanNode): readonly PlanNode[] {
  return [node, ...node.children.flatMap(nodesOf)]
}

/** The labels of a plan, each behind two spaces for each node above it. */
export function outlineOf({ label, children }: PlanNode, depth = 0): string {
  const below = children.map((child) => `\n${outlineOf(child, depth + 1)}`)
  return `${"  ".repeat(depth)}${label}${below.join("")}`
}

/** The first node whose label starts with a text. Throws when there is none. */
export function nodeOf(root: PlanNode, start: string): PlanNode {
  const node = nodesOf(root).find(({ label }) => label.startsWith(start))
  if (node === undefined) {
    throw new Error(`No node starts with "${start}" in:\n${outlineOf(root)}`)
  }
  return node
}

/** A time or a cost without the noise of its last digits, to compare a sum. */
export function rounded(value: number | null): number | null {
  return value === null ? null : Number(value.toFixed(6))
}
