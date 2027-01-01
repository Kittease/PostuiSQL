// What the formatter has to know of the words of MySQL and MariaDB.
import type { FormatWords } from "../../core/index.ts"
import { words } from "./words.ts"

/** The words of `mysqlDialect` and of `mariadbDialect` for the formatter. */
export const formatWords: FormatWords = {
  unaryOperators: new Set(words("- + ~ !")),
  values: new Set(
    words(`
      current_date current_role current_time current_timestamp current_user default end false
      localtime localtimestamp maxvalue null true utc_date utc_time utc_timestamp
    `),
  ),
  functions: new Set(
    words(`
      convert current_date current_role current_time current_timestamp current_user database grouping
      if insert left localtime localtimestamp match mod repeat replace right row schema truncate
      utc_date utc_time utc_timestamp
    `),
  ),
  keywordsAfterAs: new Set(words("of select table values with")),
  keepsBodies: true,
}
