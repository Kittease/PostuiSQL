// Runs native executables in a real console of Windows, types as a terminal does, and reads what is
// drawn. Needs `npm run build`. It prints what it saw, since only CI has a Windows machine.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { after, describe, test } from "node:test"
import { binaryPath } from "../scripts/paths.ts"
import { type ConsoleProgram, openPseudoConsole, pressed } from "./helpers/pseudo-console.ts"

const skip = process.platform === "win32" ? false : "Only Windows has this console"

/** A key: what a terminal sends for it as a sequence, and what Windows Terminal sends. */
interface Key {
  readonly plain: string
  readonly windows: string
}

const alt = 256
const control = 8
const shift = 16

function key(plain: string, code: number, scan: number, unit = 0, held = 0): Key {
  return { plain, windows: pressed({ code, scan, unit, held }) }
}

/** What a terminal sends in the same way in both forms, such as the mouse. */
const same = (text: string): Key => ({ plain: text, windows: text })

/** A click with the left button. The first cell is 0, 0. */
const click = (x: number, y: number): Key =>
  same(`\x1b[<0;${x + 1};${y + 1}M\x1b[<0;${x + 1};${y + 1}m`)

const keys = {
  j: key("j", 0x4a, 0x24, 0x6a),
  q: key("q", 0x51, 0x10, 0x71),
  é: key("é", 0x32, 0x03, 0xe9),
  colon: key(":", 0xba, 0x27, 0x3a, shift),
  question: key("?", 0xbf, 0x35, 0x3f, shift),
  up: key("\x1b[A", 0x26, 0x48, 0, alt),
  down: key("\x1b[B", 0x28, 0x50, 0, alt),
  right: key("\x1b[C", 0x27, 0x4d, 0, alt),
  left: key("\x1b[D", 0x25, 0x4b, 0, alt),
  home: key("\x1b[H", 0x24, 0x47, 0, alt),
  end: key("\x1b[F", 0x23, 0x4f, 0, alt),
  pageUp: key("\x1b[5~", 0x21, 0x49, 0, alt),
  pageDown: key("\x1b[6~", 0x22, 0x51, 0, alt),
  f1: key("\x1bOP", 0x70, 0x3b),
  f5: key("\x1b[15~", 0x74, 0x3f),
  tab: key("\t", 0x09, 0x0f, 0x09),
  shiftTab: key("\x1b[Z", 0x09, 0x0f, 0x09, shift),
  escape: key("\x1b", 0x1b, 0x01, 0x1b),
  enter: key("\r", 0x0d, 0x1c, 0x0d),
  backspace: key("\x7f", 0x08, 0x0e, 0x08),
  controlC: key("\x03", 0x43, 0x2e, 0x03, control),
  controlD: key("\x04", 0x44, 0x20, 0x04, control),
  controlH: key("\x08", 0x48, 0x23, 0x08, control),
  controlJ: key("\n", 0x4a, 0x24, 0x0a, control),
  controlK: key("\x0b", 0x4b, 0x25, 0x0b, control),
  controlSpace: key("\x00", 0x20, 0x39, 0x20, control),
}

const home = skip === false ? mkdtempSync(join(tmpdir(), "postuisql-console-")) : ""
after(() => {
  if (home !== "") {
    rmSync(home, { recursive: true, force: true })
  }
})

/** The environment of Windows Terminal, without the settings of who runs the test. */
function environment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home }
  for (const name of ["TERM", "COLORTERM", "NO_COLOR"]) {
    delete env[name]
  }
  return env
}

const forms = [
  { form: "windows", title: "the events of Windows Terminal" },
  { form: "plain", title: "the sequences of the other terminals" },
] as const

describe("the interface in the console of Windows", { skip }, () => {
  for (const { form, title } of forms) {
    test(`it takes ${title}, draws, and gives the console back`, { timeout: 300_000 }, async () => {
      assert.ok(existsSync(binaryPath), `${binaryPath} does not exist. Run npm run build first.`)
      // On the home directory of the test, --project-dir leaves no repository to search for.
      const command = `"${resolve(binaryPath)}" --demo --project-dir "${home}"`
      const program = openPseudoConsole(command, {
        columns: 100,
        rows: 30,
        env: environment(),
      })
      try {
        await useInterface(program, form)
      } finally {
        program.stop()
      }
    })
  }
})

async function useInterface(program: ConsoleProgram, form: "windows" | "plain"): Promise<void> {
  const { screen, type } = program
  const failures: string[] = []
  const show = (title: string) => console.log(`--- ${title}\n${screen.text()}\n---`)

  /** Sends a key, and notes whether the screen then shows a text that it did not have. */
  const step = async (name: string, sent: Key, expected: RegExp) => {
    const already = expected.test(screen.text())
    type(sent[form])
    const shown = !already && (await program.shows(expected, 10_000))
    const line = `${shown ? "ok    " : "FAILED"} ${name}: sent ${JSON.stringify(sent[form])}, expected ${expected}`
    console.log(already ? `${line}, which was already there` : line)
    if (!shown) {
      failures.push(line)
      show(`the screen after ${name}`)
    }
  }

  const started = await program.shows(/row 1 of 64/)
  show("the screen at the start")
  console.log(`modes ${[...screen.modes].join(" ")}`)
  if (!started) {
    console.log(JSON.stringify(program.raw().slice(0, 4000)))
  }
  assert.ok(started, "The interface did not draw the rows of the demo.")
  assert.match(screen.text(), /^╭─ 1 Profiles ─+╮╭─ 5 SQL · orders ─+╮$/m)

  await step("j", keys.j, /row 2 of 64/)
  await step("Down", keys.down, /row 3 of 64/)
  await step("Up", keys.up, /row 2 of 64/)
  await step("End", keys.end, /created_at timestamptz · /)
  await step("Home", keys.home, /row 2 of 64 · id bigint/)
  await step("PgDn", keys.pageDown, /row 19 of 64/)
  await step("PgUp", keys.pageUp, /row 2 of 64/)
  await step("Ctrl+d", keys.controlD, /row 10 of 64/)
  const lines = screen.text().split("\n")
  const y = lines.findIndex((line) => line.includes(" 1050 "))
  await step("a click", click((lines[y] ?? "").indexOf("1050"), y), /row 15 of 64/)
  // The hints of the SQL editor, then those of the rows.
  await step("Shift+Tab", keys.shiftTab, /Enter run · i insert/)
  await step("Tab", keys.tab, /dd delete/)
  await step("Ctrl+k", keys.controlK, /Enter run · i insert/)
  await step("Ctrl+j", keys.controlJ, /dd delete/)
  await step("?", keys.question, /1-\d+ of \d+/)
  show("the help")
  await step("Esc", keys.escape, /dd delete/)
  await step(":", keys.colon, /COMMAND/)
  await step("é", keys.é, /^ :é/m)
  await step("Backspace", keys.backspace, /^ :$/m)
  await step("Esc again", keys.escape, /NORMAL/)

  program.resize(120, 40)
  // The last line is the hints, now at the right place and as wide as the rest. They are those of the
  // rows, where q quits: in the SQL editor, it records a macro.
  const resized = await program.shows(/^(?:.*\n){39}.*dd delete.*\? help$/, 10_000)
  show("the screen at 120x40")
  if (!resized) {
    failures.push("FAILED the change of size")
  }

  type(keys.q[form])
  const status = await Promise.race([
    program.ended,
    new Promise<string>((done) => setTimeout(() => done("still running"), 30_000).unref()),
  ])
  console.log(`q: exit code ${status}`)
  console.log(`modes ${[...screen.modes].join(" ")}`)
  console.log(`sequences not understood by the test: ${[...screen.unknown].join(" ")}`)
  assert.deepEqual(failures, [])
  assert.equal(status, 0)
  assert.equal(screen.modes.has(1049), false, "The alternate screen was not left.")
}

/** The bytes that must arrive for each key. */
const bytes: readonly (readonly [name: string, sent: Key, expected: string])[] = [
  ["j", keys.j, "6a"],
  ["é", keys.é, "c3 a9"],
  ["日😀", same("日😀"), "e6 97 a5 f0 9f 98 80"],
  ["Up", keys.up, "1b 5b 41"],
  ["Down", keys.down, "1b 5b 42"],
  ["Right", keys.right, "1b 5b 43"],
  ["Left", keys.left, "1b 5b 44"],
  ["Home", keys.home, "1b 5b 48"],
  ["End", keys.end, "1b 5b 46"],
  ["PgUp", keys.pageUp, "1b 5b 35 7e"],
  ["PgDn", keys.pageDown, "1b 5b 36 7e"],
  ["F1", keys.f1, "1b 4f 50"],
  ["F5", keys.f5, "1b 5b 31 35 7e"],
  ["Tab", keys.tab, "09"],
  ["Shift+Tab", keys.shiftTab, "1b 5b 5a"],
  ["Esc", keys.escape, "1b"],
  ["Enter", keys.enter, "0d"],
  ["Backspace", keys.backspace, "7f"],
  ["Ctrl+c", keys.controlC, "03"],
  ["Ctrl+d", keys.controlD, "04"],
  ["Ctrl+h", keys.controlH, "08"],
  ["Ctrl+j", keys.controlJ, "0a"],
  ["Ctrl+Space", keys.controlSpace, "00"],
  ["a click", click(4, 2), "1b 5b 3c 30 3b 35 3b 33 4d 1b 5b 3c 30 3b 35 3b 33 6d"],
  ["a paste", same("\x1b[200~a b\x1b[201~"), "1b 5b 32 30 30 7e 61 20 62 1b 5b 32 30 31 7e"],
]

describe("the bytes that a program receives from the console of Windows", { skip }, () => {
  const executable = join(home, "console-keys.exe")
  let built = false

  /** Builds the program that notes the bytes, once. */
  const build = () => {
    if (!built) {
      const args = ["scripts/build.ts", "test/programs/console-keys.ts", executable]
      const { status } = spawnSync(process.execPath, args, { stdio: "inherit" })
      assert.equal(status, 0, "The program does not build. See the errors above.")
      built = true
    }
  }

  // The runtime alone is there to compare, and its result is only printed: once it reads every key,
  // `src/ui/windows-console.ts` is not needed any more. One form is enough for it.
  for (const reader of ["console", "runtime"] as const) {
    for (const { form, title } of reader === "console" ? forms : forms.slice(0, 1)) {
      test(`${reader}: ${title}`, { timeout: 300_000 }, async () => {
        build()
        const file = join(home, `${reader}-${form}.log`)
        const program = openPseudoConsole(`"${executable}" "${file}" ${reader}`, {
          columns: 80,
          rows: 24,
          env: environment(),
        })
        try {
          const failures = await readBytes(program, form, file, reader === "console" ? 5000 : 500)
          if (reader === "console") {
            assert.deepEqual(failures, [])
            assert.equal(await program.ended, 0)
          }
        } finally {
          program.stop()
        }
      })
    }
  }
})

const pause = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds))

/**
 * Sends every key, and gives those whose bytes were not the expected ones.
 *
 * @param patience how many milliseconds something has to arrive.
 */
async function readBytes(
  program: ConsoleProgram,
  form: "windows" | "plain",
  file: string,
  patience: number,
): Promise<string[]> {
  const failures: string[] = []
  const noted = () => (existsSync(file) ? readFileSync(file, "utf8").split("\n") : [])
  const ticks = () => noted().filter((line) => line === "tick").length
  const received = () =>
    noted()
      .filter((line) => line.startsWith("got "))
      .map((line) => line.slice(4))
      .join(" ")
  const until = async (done: () => boolean, milliseconds: number) => {
    const limit = Date.now() + milliseconds
    while (!done() && Date.now() < limit) {
      await pause(20)
    }
    return done()
  }
  const check = (name: string, worked: boolean, detail: string) => {
    console.log(`${worked ? "ok    " : "FAILED"} ${name}: ${detail}`)
    if (!worked) {
      failures.push(`${name}: ${detail}`)
    }
  }

  /** A read that waits for a key stops the program, and with it the lines that count time. */
  const checkTime = async (when: string) => {
    const before = ticks()
    await until(() => ticks() >= before + 4, 5000)
    check(`time passes ${when}`, ticks() >= before + 4, `${ticks() - before} ticks`)
  }

  assert.ok(await until(() => noted().length > 1, 60_000), "The program did not start.")
  console.log(noted()[0])
  for (const [name, sent, expected] of bytes) {
    const before = received().length
    const news = () => received().slice(before).trim()
    program.type(sent[form])
    await until(() => news().length >= expected.length, patience)
    // What comes in excess comes at once.
    await pause(100)
    check(name, news() === expected, `expected ${expected}, received ${news()}`)
    if (name === "Up") {
      await checkTime("after an arrow")
    }
  }

  await checkTime("after a paste")
  program.resize(90, 30)
  await until(() => noted().includes("size 90x30"), patience)
  const sizes = noted().filter((line) => line.startsWith("size "))
  check("a change of size", sizes.includes("size 90x30"), sizes.join(", "))
  program.type(keys.q[form])
  const ended = await Promise.race([program.ended, pause(5000).then(() => "still running")])
  check("q ends it", ended === 0, `exit code ${ended}`)
  return failures
}
