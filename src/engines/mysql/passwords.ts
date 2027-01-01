// Where a password is written in the SQL of MySQL and MariaDB.
import { words } from "./words.ts"

/** What `BY` follows when no password comes after it. */
const beforeOtherBy: ReadonlySet<string> = new Set(
  words("enclosed escaped group order partition starting subpartition terminated"),
)

/** The plugins that check a password: `IDENTIFIED WITH caching_sha2_password AS '...'`. */
const plugin = /(?:_password|ed25519|parsec|^auth_\w+)`?$/i

/** What is not the name of an account, such as what a variable follows in `WHERE @a = '...'`. */
const neverAccounts: ReadonlySet<string> = new Set(
  words(`
    and by case else global having if in like limit not on or return select session set then until
    values when where while xor
  `),
)

/** Whether a word can be the name of an account. */
function isAccount(word: string): boolean {
  return /^[`\w$]/.test(word) && !neverAccounts.has(word)
}

/** See `DialectWords.precedesPassword`. */
export function precedesPassword(word: string, previous: string): boolean {
  const last = word.toLowerCase()
  const before = previous.toLowerCase()
  // PASSWORD '...', SOURCE_PASSWORD = '...' and SET PASSWORD = '...'
  if (/passw(?:or)?d[`"]?$/.test(last)) return true
  // PASSWORD('...') and OLD_PASSWORD('...')
  if (last === "(") return /passw(?:or)?d$/.test(before)
  if (last === "by") return !beforeOtherBy.has(before)
  if (last === "as" || last === "using") return plugin.test(before)
  // SET PASSWORD FOR ada = '...'
  if (before === "for" && isAccount(last)) return true
  // SET PASSWORD FOR 'ada'@'%' = '...': the words start again after the string 'ada'.
  if (last === "for") return before === "password"
  if (last.startsWith("@") && !last.startsWith("@@")) return before === "" || isAccount(before)
  // SET PASSWORD FOR CURRENT_USER() = '...'. Two words are too few to tell it from `f() = '...'`.
  return last === ")" && before === "("
}
