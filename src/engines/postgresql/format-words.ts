// What the formatter has to know of the words of PostgreSQL.
import type { FormatWords } from "../../core/index.ts"

function words(list: string): ReadonlySet<string> {
  return new Set(list.trim().split(/\s+/))
}

/** The words of `postgresqlDialect` for the formatter. */
export const formatWords: FormatWords = {
  unaryOperators: words("- + ~ @ |/ ||/ !!"),
  values: words(`
    current_catalog current_date current_role current_schema current_time current_timestamp
    current_user default end false localtime localtimestamp null session_user system_user true user
  `),
  functions: words(`
    array cast current_time current_timestamp grouping left localtime localtimestamp replace right
    row
  `),
  keywordsAfterAs: words(`
    delete execute function insert materialized merge not on range select table update values with
  `),
  keepsBodies: false,
}
