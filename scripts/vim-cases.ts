// Asks the vim of this machine what it does with the cases of test/fixtures/vim-objects.ts,
// vim-repeat.ts, vim-registers.ts, vim-macros.ts and vim-marks.ts, and prints those where it does
// something else than is written: node scripts/vim-cases.ts
//
// It is not part of `npm run verify`: a machine may have no vim, or another version of it.
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type MacroCase, macroCases } from "../test/fixtures/vim-macros.ts"
import {
  buffersCases,
  firstBuffer,
  markCases,
  macroCases as markMacroCases,
  secondBuffer,
} from "../test/fixtures/vim-marks.ts"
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

/**
 * Runs each case of marks in new buffers, one or two, as if their text was just read: without an undo step
 * nor a jump. The errors are only hidden when no macro is played, since vim waits after each of them.
 */
const marksProgram = `
set nocompatible encoding=utf-8 noswapfile nomodeline viminfo= belloff=all hidden
set backspace=indent,eol,start
let g:results = []
func! AskAll()
  for case in json_decode(join(readfile($CASES), "\\n"))
    silent! %bwipeout!
    delmarks A-Z
    for given in case.given
      call setreg(given[0], given[1:], 'v')
    endfor
    let numbers = []
    for buffer in case.buffers
      enew
      call add(numbers, bufnr())
      setlocal undolevels=-1
      call setline(1, buffer.lines)
      setlocal undolevels=1000
      call setpos("''", [0, 1, 1, 0])
      call setcursorcharpos(buffer.line, buffer.column)
      for keys in buffer.keys
        let typed = substitute(keys, '<BS>', "\\<BS>", 'g')
        if keys =~ '@'
          call feedkeys(typed, 'xt')
        else
          silent! call feedkeys(typed, 'xt')
        endif
        let &g:undolevels = &g:undolevels
      endfor
    endfor
    let marks = []
    for name in ['a', 'b', 'A', "'"]
      let at = getpos("'" . name)
      if at[1] > 0
        call add(marks, name . at[1] . ':' . at[2])
      endif
    endfor
    let texts = map(copy(numbers), 'getbufline(v:val, 1, "$")')
    call add(g:results, [texts, index(numbers, bufnr()), line('.'), charcol('.'), join(marks)])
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

/** A text whose cursor is at \`|\`, as the programs read it, with the keys to type there. */
function typedOn(text: string, keys: string) {
  const above = text.slice(0, text.indexOf("|")).split("\n")
  return {
    keys: named(keys, 0).split(" "),
    lines: text.replace("|", "").split("\n"),
    line: above.length,
    column: (above.at(-1)?.length ?? 0) + 1,
  }
}

function askVim(cases: readonly (VimCase | RegisterCase | MacroCase)[]): VimResult[] {
  return runVim(
    program,
    cases.map((one) => ({
      ...typedOn(isMacro(one) ? one[2] : one[1], one[0]),
      given: isMacro(one) ? one[1].map((register) => named(register, 2)) : [],
      isMacro: isMacro(one),
    })),
  )
}

/** Runs a program of vim, which reads the cases in a file and writes what it found in another one. */
function runVim<Result>(program: string, cases: readonly unknown[]): Result[] {
  const folder = mkdtempSync(join(tmpdir(), "vim-cases-"))
  const paths = {
    CASES: join(folder, "cases.json"),
    RESULTS: join(folder, "results.json"),
    REGISTERS: registers,
  }
  const script = join(folder, "run.vim")
  try {
    writeFileSync(script, program)
    writeFileSync(paths.CASES, JSON.stringify(cases))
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

/** Prints a case when vim does something else. */
function compare(keys: string, where: string, why: string, expected: unknown, found: unknown) {
  if (JSON.stringify(found) !== JSON.stringify(expected)) {
    others++
    console.log(
      `${JSON.stringify(keys)} on ${JSON.stringify(where)} (${why})\n` +
        `  written ${JSON.stringify(expected)}\n  vim     ${JSON.stringify(found)}`,
    )
  }
}

for (const [index, one] of cases.entries()) {
  const [keys, before, after, register, why] = isMacro(one)
    ? [one[0], one[2], one[3], one[4], one[5]]
    : one
  const [lines, line, column, texts] = results[index] ?? [[], 0, 0, []]
  const held =
    isMacro(one) && typeof register !== "string"
      ? about(texts, register)
      : written(texts, typeof register !== "string")
  compare(keys, before, why, [after, register], [marked(lines, line, column), held])
}

/** The texts of the buffers, which one is on the screen, its cursor, and the marks. */
type MarksResult = readonly [string[][], number, number, number, string]

function shownTexts([texts, shown, line, column]: MarksResult): string[] {
  return texts.map((lines, index) =>
    index === shown ? marked(lines, line, column) : lines.join("\n"),
  )
}

const inTwoBuffers = [...buffersCases, ...markMacroCases]
const marksResults = runVim<MarksResult>(marksProgram, [
  ...markCases.map(([keys, before]) => ({ given: [], buffers: [typedOn(before, keys)] })),
  ...inTwoBuffers.map(([first, second, given]) => ({
    given,
    buffers: [typedOn(firstBuffer, first), typedOn(secondBuffer, second)],
  })),
])
const nothing: MarksResult = [[], 0, 0, 0, ""]
for (const [index, [keys, before, after, marks, why]] of markCases.entries()) {
  const result = marksResults[index] ?? nothing
  compare(keys, before, why, [after, marks], [shownTexts(result)[0], result[4]])
}
for (const [index, [first, second, given, after, why]] of inTwoBuffers.entries()) {
  const result = marksResults[markCases.length + index] ?? nothing
  compare(`${first}, then ${second}`, given.join(" "), why, after, shownTexts(result))
}
const count = cases.length + marksResults.length
console.log(`${count} cases, ${others} where vim does something else`)
process.exitCode = others === 0 ? 0 : 1
