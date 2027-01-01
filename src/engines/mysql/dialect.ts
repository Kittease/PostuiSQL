// The SQL of MySQL, as `src/sql` needs to know it.
import type { Dialect } from "../../core/index.ts"
import { mysqlCompletionWords } from "./completion-words.ts"
import { createDialect } from "./create-dialect.ts"
import { mysqlKeywords } from "./keywords.ts"

/** The dialect of MySQL. */
export const mysqlDialect: Dialect = createDialect({
  keywords: mysqlKeywords,
  completion: mysqlCompletionWords,
  // The digits are the version from which the server runs it. MySQL skips `/*M! */`.
  executedComment: /\/\*!(?:\d{5,6})?/y,
  // The JavaScript routines of MySQL 9.
  dollarQuotes: true,
  comparesJson: true,
})
