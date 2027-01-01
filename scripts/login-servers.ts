// The servers of MySQL and MariaDB that the tests of their client need: several versions, with the
// certificates of `test/fixtures/tls/`, and where a test may change anything.
//
// They take more than 1 GB, so a run starts them once, in a process of its own: the keeper,
// `keep-login-servers.ts`. It gives them to one test file at a time, since accounts and global
// settings belong to a whole server, and removes them when the process that started it is gone.
// A test uses them through `test/helpers/login-servers.ts`, which also runs as a native executable.
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"

/** The password of `root`. */
export const rootPassword = "root secret"

/** A version to test. */
export interface LoginServerVersion {
  readonly image: string
  readonly isMariaDb: boolean
  /** What its program needs besides the certificates. A plugin goes here, not in a test. */
  readonly args: readonly string[]
  /** The memory that its container can have, with the files of its data. */
  readonly memoryMb: number
}

// Four of them run at the same time, so each one gets little memory.
const small = ["--innodb-buffer-pool-size=32M", "--max-allowed-packet=64M"]
const withPam = ["--plugin-load-add=auth_pam", "--pam-use-cleartext-plugin=ON"]
const withEd25519 = "--plugin-load-add=auth_ed25519"

/** The versions of the spike, TSQL-148: two with long-term support for each engine. */
export const versions: readonly LoginServerVersion[] = [
  {
    image: "mysql:8.4",
    isMariaDb: false,
    args: [...small, "--performance-schema=OFF", "--mysql-native-password=ON"],
    memoryMb: 1024,
  },
  { image: "mysql:9", isMariaDb: false, args: small, memoryMb: 1024 },
  {
    image: "mariadb:10.11",
    isMariaDb: true,
    args: [...small, ...withPam, withEd25519],
    memoryMb: 768,
  },
  {
    image: "mariadb:11",
    isMariaDb: true,
    args: [...small, ...withPam, withEd25519, "--plugin-load-add=auth_parsec"],
    memoryMb: 768,
  },
]

/** A server that the keeper has started. */
export interface RunningServer {
  readonly image: string
  /** The name of its container. */
  readonly name: string
  /** Its port on 127.0.0.1. */
  readonly port: number
}

/**
 * What the keeper sends, on one line, to a program whose turn has come. The turn lasts until that
 * program closes the connection.
 */
export interface Turn {
  readonly servers: readonly RunningServer[]
  /** Why there is no server, or an empty text. */
  readonly error: string
}

/** The variable that gives the port of the keeper of a run to its tests. */
export const keeperVariable = "POSTUISQL_LOGIN_SERVERS"

/** A keeper that runs, with its servers. */
export interface Keeper {
  /** The port of 127.0.0.1 where it gives turns. */
  readonly port: number
  /** Removes the servers, and waits until they are gone. */
  readonly stop: () => Promise<void>
}

/**
 * Starts a keeper, and waits until its servers take connections. When another run has servers, it
 * first waits for its end, without a limit. Call `stop` at the end: if this process dies before, the
 * keeper sees it and removes the servers by itself.
 */
export function startKeeper(): Promise<Keeper> {
  const program = fileURLToPath(new URL("keep-login-servers.ts", import.meta.url))
  return new Promise((resolve, reject) => {
    // Not `process.execPath`, which is the test itself when it runs as a native executable. In a
    // group of its own, because Ctrl+C would otherwise stop it before it has removed the servers.
    const child = spawn("node", [program], {
      detached: true,
      stdio: ["pipe", "pipe", "inherit"],
    })
    let isOver = false
    let tellEnd = () => {}
    child.on("error", (error) => {
      reject(new Error(`The keeper of the test servers did not start: ${error.message}`))
    })
    child.on("close", () => {
      isOver = true
      tellEnd()
      reject(new Error("The test servers of MySQL and MariaDB did not start. The reason is above."))
    })
    const stop = () =>
      new Promise<void>((done) => {
        tellEnd = done
        if (isOver) {
          done()
        } else {
          child.stdin?.end()
        }
      })
    let text = ""
    child.stdout?.on("data", (chunk: Buffer) => {
      text += chunk.toString("utf8")
      if (text.includes("\n")) {
        resolve({ port: Number(text), stop })
      }
    })
  })
}
