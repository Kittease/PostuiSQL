// Asks the vim of this machine what it does with the cases of test/fixtures/vim-objects.ts and
// vim-repeat.ts, and prints those where it does something else than what is written there:
// node scripts/vim-cases.ts
//
// It is not part of `npm run verify`: a machine may have no vim, or another version of it.
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { doubledCases, objectCases, type VimCase } from "../test/fixtures/vim-objects.ts"
import { repeatCases } from "../test/fixtures/vim-repeat.ts"

/** The names that vim has for the keys that a terminal sends as several bytes, or as another key. */
const keyNames: readonly (readonly [bytes: string, name: string])[] = [
  ["\x7f", "<BS>"],
  ["\x1b[3~", "<Del>"],
  ["\x1b[D", "<Left>"],
]

/**
 * Runs each case in the same buffer. Each part of the keys is typed once the last one ended, and is an
 * undo step of its own. Backspace erases what was there before, as vim does with its default settings
 * for users.
 */
const program = `
set nocompatible encoding=utf-8 noswapfile nomodeline viminfo= belloff=all
set backspace=indent,eol,start
let g:results = []
new
for case in json_decode(join(readfile($CASES), "\\n"))
  exe "normal! \\<Esc>"
  silent %delete _
  call setline(1, case.lines)
  call setreg('"', [], 'v')
  call setcursorcharpos(case.line, case.column)
  let &g:undolevels = &g:undolevels
  for keys in case.keys
    for name in ${JSON.stringify(keyNames.map(([, name]) => name))}
      let keys = substitute(keys, name, eval('"\\' . name . '"'), 'g')
    endfor
    call feedkeys(keys, 'x')
    let &g:undolevels = &g:undolevels
  endfor
  call add(g:results, [getline(1, '$'), line('.'), charcol('.'), getreg('"')])
endfor
call writefile([json_encode(g:results)], $RESULTS)
qa!
`

/** A text with \`|\` at a place of vim, whose lines and columns start at 1. */
function marked(lines: readonly string[], line: number, column: number): string {
  return lines
    .map((text, index) =>
      index === line - 1 ? `${text.slice(0, column - 1)}|${text.slice(column - 1)}` : text,
    )
    .join("\n")
}

function askVim(cases: readonly VimCase[]): (readonly [string[], number, number, string])[] {
  const folder = mkdtempSync(join(tmpdir(), "vim-cases-"))
  const paths = {
    CASES: join(folder, "cases.json"),
    RESULTS: join(folder, "results.json"),
  }
  const script = join(folder, "run.vim")
  try {
    writeFileSync(script, program)
    writeFileSync(
      paths.CASES,
      JSON.stringify(
        cases.map(([keys, before]) => {
          const above = before.slice(0, before.indexOf("|")).split("\n")
          return {
            keys: keyNames
              .reduce((typed, [bytes, name]) => typed.replaceAll(bytes, name), keys)
              .split(" "),
            lines: before.replace("|", "").split("\n"),
            line: above.length,
            column: (above.at(-1)?.length ?? 0) + 1,
          }
        }),
      ),
    )
    execFileSync("vim", ["-u", "NONE", "-i", "NONE", "-N", "-n", "-es", "-S", script], {
      env: { ...process.env, ...paths },
      stdio: "ignore",
      timeout: 60_000,
    })
    return JSON.parse(readFileSync(paths.RESULTS, "utf8"))
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

/** A case of a doubled quote, as vim can know it. */
function escaped([keys, before, after, register, why]: VimCase): VimCase {
  const withBackslash = (text: string) => text.replaceAll("''", "\\'")
  return [keys, withBackslash(before), withBackslash(after), withBackslash(register), why]
}

const cases = [...objectCases, ...doubledCases.map(escaped), ...repeatCases]
const results = askVim(cases)
let others = 0
for (const [index, [keys, before, after, register, why]] of cases.entries()) {
  const result = results[index]
  const found = result === undefined ? null : [marked(result[0], result[1], result[2]), result[3]]
  if (JSON.stringify(found) !== JSON.stringify([after, register])) {
    others++
    console.log(
      `${JSON.stringify(keys)} on ${JSON.stringify(before)} (${why})\n` +
        `  written ${JSON.stringify([after, register])}\n  vim     ${JSON.stringify(found)}`,
    )
  }
}
console.log(`${cases.length} cases, ${others} where vim does something else`)
process.exitCode = others === 0 ? 0 : 1
