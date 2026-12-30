import type { ChartSpec } from "./chart.ts"
import type { ScopedRef } from "./scope.ts"

/** A `:name` parameter declared in the header of a snippet. */
export interface SnippetParam {
  readonly name: string
  /** The type as SQL writes it, or null when not declared. */
  readonly type: string | null
  readonly defaultValue: string | null
}

/**
 * A saved query. Its name is the path below `queries/`, with `/` between folders and without
 * `.sql`.
 */
export interface Snippet extends ScopedRef {
  /** The whole file, header included. This is what gets saved. */
  readonly text: string
  /** Read from the header in `text`, like the fields below. */
  readonly title: string | null
  readonly description: string | null
  readonly params: readonly SnippetParam[]
  readonly chart: ChartSpec | null
}

/** The SQL of a snippet, without the mark that some Windows editors write first: servers refuse it. */
export function snippetSql({ text }: Snippet): string {
  return text.startsWith("\uFEFF") ? text.slice(1) : text
}
