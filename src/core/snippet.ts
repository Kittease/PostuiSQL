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

/**
 * The text of a snippet as an editor shows it: the line break that ends the file is not one more
 * line to edit. `endWithLineBreak` puts it back.
 */
export function snippetText(snippet: Snippet): string {
  return snippetSql(snippet).replace(/(\r\n|\r|\n)$/, "")
}

/**
 * A text as a file keeps it: with one line break at its end, of the kind that it already has. Empty
 * lines at the end are left out, and a text without anything else becomes an empty one.
 */
export function endWithLineBreak(text: string): string {
  let end = text.length
  while (end > 0 && (text[end - 1] === "\n" || text[end - 1] === "\r")) {
    end--
  }
  const lineBreak = /\r\n|\r|\n/.exec(text)?.[0] ?? "\n"
  return end === 0 ? "" : text.slice(0, end) + lineBreak
}
