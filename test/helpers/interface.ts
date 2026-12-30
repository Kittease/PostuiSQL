// The interface on the real services, for the integration tests: profiles in files, the keychain of
// the system, and a server. Only the clipboard is a fake, as the one of the system belongs to whoever
// runs the tests.
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after } from "node:test"
import { createTestApp } from "tui"
import { FakeClipboard } from "../../src/core/fakes/index.ts"
import { createServices } from "../../src/services.ts"
import { type AppShell, createApp } from "../../src/ui/app.ts"

/** The interface, on a screen in memory. */
export interface TestInterface {
  readonly app: AppShell
  readonly terminal: ReturnType<typeof createTestApp>
  readonly clipboard: FakeClipboard
  /** Presses keys one after the other, then waits for what they started. */
  press: (...keys: string[]) => Promise<void>
  /** Waits until nothing runs, or until a dialog waits for the user. */
  settle: () => Promise<void>
  screen: () => string
  /** Closes the interface, and the connection with it. */
  finish: () => Promise<void>
}

/** How an interface is opened. */
export interface TestInterfaceOptions {
  /** The size of the screen: 80x24 unless given. */
  readonly columns?: number
  readonly rows?: number
  /** The home directory to use again, as after a restart. Without it, a new and empty one. */
  readonly home?: string
}

/** A directory with profiles. */
export interface TestProject {
  /** The pgpass file, which does not exist until a test writes it. */
  readonly pgpass: string
  /** The file of the profiles. */
  readonly profiles: string
  /** The directory that holds everything, the repository and the home directories included. */
  readonly directory: string
  open: (options?: TestInterfaceOptions) => Promise<TestInterface>
}

/**
 * Creates a project that is removed after the tests. Nothing of whoever runs the tests is read:
 * neither profiles nor passwords. The entries of a repository in the keychain have its path in their
 * name, so none can exist for this one.
 *
 * @param profiles the content of `profiles.toml`.
 */
export function createTestProject(profiles: string): TestProject {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "postuisql-")))
  after(() => rmSync(directory, { recursive: true, force: true }))
  const pgpass = join(directory, "pgpass")
  process.env.PGPASSFILE = pgpass
  delete process.env.PGPASSWORD
  mkdirSync(join(directory, ".postuisql"))
  const file = join(directory, ".postuisql", "profiles.toml")
  writeFileSync(file, profiles)
  return {
    pgpass,
    profiles: file,
    directory,
    open: async ({ columns = 80, rows = 24, home } = {}) => {
      const clipboard = new FakeClipboard()
      const real = servicesOf(directory, home ?? mkdtempSync(join(directory, "home-")))
      const services = { ...real, clipboard }
      const app = createApp(services, "dark", await services.config.settings())
      const terminal = createTestApp({ columns, rows, view: app.view, keys: app.keys })
      app.start({ redraw: () => terminal.frame.redraw(), stop: () => {}, lend: (work) => work() })
      const settle = async () => {
        // Drawing can ask for more, such as the rows that come into view.
        do {
          await app.idle()
          terminal.settle()
        } while (app.busy())
      }
      await settle()
      return {
        app,
        terminal,
        clipboard,
        press: async (...keys) => {
          for (const key of keys) {
            terminal.press(key)
          }
          await settle()
        },
        settle,
        screen: () => terminal.screen().join("\n"),
        finish: async () => {
          app.detach()
          await app.idle()
        },
      }
    },
  }
}

/**
 * The real services, with a home directory of the test. Docker needs the real one, so it is put back.
 */
function servicesOf(directory: string, home: string) {
  const { HOME, USERPROFILE } = process.env
  process.env.HOME = home
  process.env.USERPROFILE = process.env.HOME
  try {
    return createServices({ projectDir: directory, warn: assert.fail })
  } finally {
    restore("HOME", HOME)
    restore("USERPROFILE", USERPROFILE)
  }
}

function restore(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name]
  } else {
    process.env[name] = value
  }
}
