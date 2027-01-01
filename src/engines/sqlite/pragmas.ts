// What the settings of SQLite do. See https://sqlite.org/pragma.html.
import type { Classification, StatementRisk } from "../../core/index.ts"

function names(list: string): readonly string[] {
  return list.trim().split(/\s+/)
}

/** Those that only tell something, even with an argument: `PRAGMA table_info(orders)`. */
const questions: readonly string[] = names(`
  table_info table_xinfo table_list index_list index_info index_xinfo foreign_key_list
  foreign_key_check integrity_check quick_check database_list collation_list compile_options
  function_list module_list pragma_list data_version freelist_count page_count
`)

/** Those that, with a value, change the connection and nothing in the file. */
const ofConnection: readonly string[] = names(`
  foreign_keys synchronous busy_timeout cache_size temp_store recursive_triggers query_only
  defer_foreign_keys ignore_check_constraints case_sensitive_like writable_schema trusted_schema
  analysis_limit automatic_index cache_spill cell_size_check checkpoint_fullfsync fullfsync
  hard_heap_limit journal_size_limit legacy_alter_table locking_mode max_page_count mmap_size
  read_uncommitted reverse_unordered_selects secure_delete shrink_memory soft_heap_limit threads
  wal_autocheckpoint
`)

/** Those that change the file as soon as they have a value. */
const ofFile: readonly string[] = names(`
  journal_mode user_version application_id auto_vacuum encoding page_size schema_version
`)

/** Those that change the file even without a value. */
const commands: readonly string[] = names("optimize wal_checkpoint incremental_vacuum")

/** The settings that the completion offers after `PRAGMA`. */
export const pragmaNames: readonly string[] = [
  ...questions,
  ...ofConnection,
  ...ofFile,
  ...commands,
]

const questionSet: ReadonlySet<string> = new Set(questions)
const connectionSet: ReadonlySet<string> = new Set(ofConnection)
const commandSet: ReadonlySet<string> = new Set(commands)

const falseValues = /^(?:0+|0x0+|off|no|false)$/

/** Removes the quotes of a word: SQLite reads `"off"`, `'off'` and `off` the same here. */
function bare(word: string): string {
  return /^['"`[]/.test(word) ? word.slice(1, -1) : word
}

/** Whether the database can be corrupted once the setting has this value. */
function canDamage(name: string, value: string): boolean {
  switch (name) {
    case "writable_schema":
      return !falseValues.test(value) && value !== "reset"
    case "schema_version":
      return true
    case "synchronous":
      return falseValues.test(value)
    case "journal_mode":
      // Nothing can then undo a write that is interrupted. SQLite also takes the first letters.
      return value !== "" && ("off".startsWith(value) || "memory".startsWith(value))
    default:
      return false
  }
}

/**
 * Tells what `PRAGMA name`, `PRAGMA name = value` or `PRAGMA name(value)` does, from its words in
 * lower case. A name that is not known counts as a write when it has a value.
 */
export function classifyPragma(words: string[]): Classification {
  const at = words[2] === "." ? 3 : 1
  const name = bare(words[at] ?? "")
  const hasValue = words.length > at + 1
  const value = bare(words[words[at + 2] === "+" ? at + 3 : at + 2] ?? "")
  const isQuestion = questionSet.has(name) || (!hasValue && !commandSet.has(name))
  if (isQuestion) return { kind: "other", wrappable: false, writes: false, risks: [] }
  const risks: StatementRisk[] = canDamage(name, value) ? ["damage"] : []
  return connectionSet.has(name)
    ? { kind: "set", wrappable: false, writes: false, risks }
    : { kind: "other", wrappable: false, writes: true, risks }
}
