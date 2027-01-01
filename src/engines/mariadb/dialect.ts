// The SQL of MariaDB, as `src/sql` needs to know it.
import type { Dialect } from "../../core/index.ts"
import { createDialect } from "../mysql/create-dialect.ts"
import { mariadbCompletionWords } from "./completion-words.ts"
import { mariadbKeywords } from "./keywords.ts"

/** The dialect of MariaDB. */
export const mariadbDialect: Dialect = createDialect({
  keywords: mariadbKeywords,
  completion: mariadbCompletionWords,
  // `/*M! */` is for MariaDB alone, and `/*! */` for MySQL too.
  executedComment: /\/\*M?!(?:\d{5,6})?/y,
  dollarQuotes: false,
  // JSON is another name of LONGTEXT.
  comparesJson: false,
})
