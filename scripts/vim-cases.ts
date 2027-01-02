// Asks the vim of this machine what it does with the cases of test/fixtures/vim-objects.ts,
// vim-repeat.ts, vim-registers.ts and vim-macros.ts, and prints those where it does something else than
// is written: node scripts/vim-cases.ts
//
// It is not part of `npm run verify`: a machine may have no vim, or another version of it.
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type MacroCase, macroCases } from "../test/fixtures/vim-macros.ts"
import { doubledCases, objectCases, type VimCase } from "../test/fixtures/vim-objects.ts"
import { type RegisterCase, registerCases } from "../test/fixtures/vim-registers.ts"
import { repeatCases } from "../test/fixtures/vim-repeat.ts"

/**
 * The names that vim has for the keys that a terminal sends as several bytes, or as another key, how
 * our editor keeps them in a macro, and how vim writes those it kept: they start with a byte that is
 * no text in UTF-8.
 */
const keyNames: readonly (readonly [bytes: string, name: string, kept: string, vim: string])[] = [
  ["\x7f", "<BS>", "\x7f", "\ufffdkb"],
  ["\x1b[3~", "<Del>", "\u0080delete\u0080", "\ufffdkD"],
  ["\x1b[D", "<Left>", "\u0080left\u0080", "\ufffdkl"],
]

/** The registers that the cases use, in the order they are written in. */
const registers = '"0123456789-ab'

/**
 * Runs each case in the same buffer, with empty registers. Each part of the keys is typed once the last
 * one ended, and is an undo step of its own. Backspace erases what was there before, as vim does with
 * its default settings for users. The error about an empty register must not end the program.
 *
 * Vim only records the keys that it takes as typed, and \`silent!\` would hide the errors that stop a
 * macro: those of the macros are typed without it, in a function, which goes on after an error.
 */
const program = `
set nocompatible encoding=utf-8 noswapfile nomodeline viminfo= belloff=all
set backspace=indent,eol,start
let g:results = []
let g:names = ${JSON.stringify(keyNames.map(([, name]) => name))}
new
func! Named(text)
  let text = a:text
  for name in g:names
    let text = substitute(text, name, eval('"\\' . name . '"'), 'g')
  endfor
  return text
endfunc
func! AskAll()
  for case in json_decode(join(readfile($CASES), "\\n"))
    exe "normal! \\<Esc>"
    silent %delete _
    call setline(1, case.lines)
    for name in reverse(split($REGISTERS, '\\zs'))
      call setreg(name, [], 'v')
    endfor
    for given in case.given
      call setreg(given[0], Named(given[1:]), 'v')
    endfor
    call setcursorcharpos(case.line, case.column)
    let &g:undolevels = &g:undolevels
    for keys in case.keys
      if case.isMacro
        call feedkeys(Named(keys), 'xt')
      else
        silent! call feedkeys(Named(keys), 'x')
      endif
      let &g:undolevels = &g:undolevels
    endfor
    let texts = map(split($REGISTERS, '\\zs'), 'getreg(v:val)')
    call add(g:results, [getline(1, '$'), line('.'), charcol('.'), texts])
  endfor
endfunc
call AskAll()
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

/** The lines, the line and the column of the cursor, and the texts of the registers. */
type VimResult = readonly [string[], number, number, string[]]

/** Whether a case is one of macros, the only ones that give registers a text before the keys. */
function isMacro(one: VimCase | RegisterCase | MacroCase): one is MacroCase {
  return one.length === 6
}

/** A text where each key that is in the column `from` of `keyNames` has the name that vim gives it. */
function named(text: string, from: 0 | 2): string {
  return keyNames.reduce((all, names) => all.replaceAll(names[from], names[1]), text)
}

function askVim(cases: readonly (VimCase | RegisterCase | MacroCase)[]): VimResult[] {
  const folder = mkdtempSync(join(tmpdir(), "vim-cases-"))
  const paths = {
    CASES: join(folder, "cases.json"),
    RESULTS: join(folder, "results.json"),
    REGISTERS: registers,
  }
  const script = join(folder, "run.vim")
  try {
    writeFileSync(script, program)
    writeFileSync(
      paths.CASES,
      JSON.stringify(
        cases.map((one) => {
          const keys = one[0]
          const before = isMacro(one) ? one[2] : one[1]
          const given = isMacro(one) ? one[1] : []
          const above = before.slice(0, before.indexOf("|")).split("\n")
          return {
            keys: named(keys, 0).split(" "),
            given: given.map((register) => named(register, 2)),
            isMacro: isMacro(one),
            lines: before.replace("|", "").split("\n"),
            line: above.length,
            column: (above.at(-1)?.length ?? 0) + 1,
          }
        }),
      ),
    )
    // Its exit code is 1 when a macro was stopped by an error. Without results, reading them throws.
    spawnSync("vim", ["-u", "NONE", "-i", "NONE", "-N", "-n", "-es", "-S", script], {
      env: { ...process.env, ...paths },
      stdio: "ignore",
      timeout: 60_000,
    })
    return JSON.parse(
      keyNames.reduce(
        (all, [, , kept, vim]) => all.replaceAll(vim, kept),
        readFileSync(paths.RESULTS, "utf8"),
      ),
    )
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

/** A case of a doubled quote, as vim can know it. */
function escaped([keys, before, after, register, why]: VimCase): VimCase {
  const withBackslash = (text: string) => text.replaceAll("''", "\\'")
  return [keys, withBackslash(before), withBackslash(after), withBackslash(register), why]
}

/** The registers as a case has them: the text of the unnamed one, or all those that are not empty. */
function written(texts: readonly string[], isList: boolean): string | readonly string[] {
  return isList
    ? texts.flatMap((text, index) => (text === "" ? [] : [`${registers.charAt(index)}${text}`]))
    : (texts[0] ?? "")
}

/** Those of the registers that a case of macros is about, as it has them. */
function about(texts: readonly string[], wanted: readonly string[]): readonly string[] {
  return wanted.map((one) => `${one.charAt(0)}${texts[registers.indexOf(one.charAt(0))] ?? ""}`)
}

const cases = [
  ...objectCases,
  ...doubledCases.map(escaped),
  ...repeatCases,
  ...registerCases,
  ...macroCases,
]
const results = askVim(cases)
let others = 0
for (const [index, one] of cases.entries()) {
  const [keys, before, after, register, why] = isMacro(one)
    ? [one[0], one[2], one[3], one[4], one[5]]
    : one
  const [lines, line, column, texts] = results[index] ?? [[], 0, 0, []]
  const held =
    isMacro(one) && typeof register !== "string"
      ? about(texts, register)
      : written(texts, typeof register !== "string")
  const found = [marked(lines, line, column), held]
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
