// How the test servers of MySQL and MariaDB are started, shared and removed, with a program that
// stands for Docker. `test/engines/mysql/login-servers.int.test.ts` uses the real ones.
import assert from "node:assert/strict"
import { type ChildProcess, spawn } from "node:child_process"
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { connect, createServer, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { after, describe, test } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { buildLimit, readJobs } from "../scripts/limits.ts"
import { keeperVariable, type Turn, versions } from "../scripts/login-servers.ts"

const keeper = fileURLToPath(new URL("../scripts/keep-login-servers.ts", import.meta.url))
const fakeDocker = fileURLToPath(new URL("fixtures/fake-docker.ts", import.meta.url))
const buildProgram = fileURLToPath(new URL("../scripts/build.ts", import.meta.url))
const refused = fileURLToPath(new URL("fixtures/refused-login-servers.ts", import.meta.url))
const temporary = mkdtempSync(join(tmpdir(), "postuisql-login-"))
const started: ChildProcess[] = []

after(() => {
  for (const child of started) {
    child.kill("SIGKILL")
  }
  rmSync(temporary, { recursive: true, force: true })
})

/** A machine of its own, with its Docker and its queue. */
class Machine {
  readonly #containers: string
  readonly #log: string
  readonly #env: NodeJS.ProcessEnv

  constructor() {
    const directory = mkdtempSync(join(temporary, "machine-"))
    this.#containers = join(directory, "containers")
    this.#log = join(directory, "log")
    mkdirSync(this.#containers)
    writeFileSync(this.#log, "")
    const program = join(directory, "docker")
    writeFileSync(program, `#!/bin/sh\nexec '${process.execPath}' '${fakeDocker}' "$@"\n`)
    chmodSync(program, 0o755)
    this.#env = {
      ...process.env,
      PATH: `${directory}${delimiter}${process.env.PATH}`,
      POSTUISQL_SLOTS_DIR: join(directory, "queue"),
      FAKE_DOCKER_LOG: this.#log,
      FAKE_DOCKER_CONTAINERS: this.#containers,
    }
  }

  get containers(): string[] {
    return readdirSync(this.#containers)
  }

  /** Adds a container that the keeper with this number has left, or keeps. */
  addContainer(name: string, pid: number): void {
    writeFileSync(join(this.#containers, name), `mysql:9 ${pid}`)
  }

  /** The commands that Docker got. */
  commands(name: string): string[][] {
    return readFileSync(this.#log, "utf8")
      .split("\n")
      .filter((line) => line !== "")
      .map((line): string[] => JSON.parse(line))
      .filter(([command]) => command === name)
  }

  /** Starts a keeper. `port` is 0 until its servers are ready. */
  keep(env: NodeJS.ProcessEnv = {}) {
    const child = spawn(process.execPath, [keeper], {
      env: { ...this.#env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    })
    started.push(child)
    const state = { port: 0, errors: "" }
    child.stdout.on("data", (chunk: Buffer) => {
      state.port = Number(chunk.toString())
    })
    child.stderr.on("data", (chunk: Buffer) => {
      state.errors += chunk.toString()
    })
    const ended = new Promise<number | null>((done) => child.on("close", done))
    return { child, state, ended }
  }
}

/** Waits for something that must happen. The time limit of the test is the only one. */
async function until(condition: () => boolean): Promise<void> {
  while (!condition()) {
    await sleep(10)
  }
}

/** Asks for a turn. `turn` is there once it has come. */
function ask(port: number): { socket: Socket; answer: { turn: Turn | null } } {
  const answer: { turn: Turn | null } = { turn: null }
  const socket = connect(port, "127.0.0.1")
  socket.on("error", () => {})
  socket.on("data", (chunk: Buffer) => {
    answer.turn = JSON.parse(chunk.toString())
  })
  return { socket, answer }
}

const options = {
  timeout: 300_000,
  skip: process.platform === "win32" && "a script cannot stand for docker.exe there",
}

describe("the keeper of the test servers", { concurrency: readJobs() ?? true }, () => {
  test("starts one server of each version, with a limit, and removes them at the end", {
    ...options,
  }, async () => {
    const machine = new Machine()
    const { child, state, ended } = machine.keep()
    await until(() => state.port !== 0)
    const runs = machine.commands("run")
    assert.equal(runs.length, 4)
    for (const args of runs) {
      const memory = args[args.indexOf("--memory") + 1]
      assert.match(memory ?? "", /^\d+m$/)
      assert.equal(args[args.indexOf("--memory-swap") + 1], memory)
      assert.ok(args.includes("--oom-score-adj"))
    }
    assert.equal(machine.containers.length, 4)
    child.stdin.end()
    assert.equal(await ended, 0)
    assert.deepEqual(machine.containers, [])
  })

  test("gives the servers to one program at a time, and cleans them in between", {
    ...options,
  }, async () => {
    const machine = new Machine()
    const { child, state, ended } = machine.keep()
    await until(() => state.port !== 0)
    const dropped = () =>
      machine.commands("exec").filter((args) => args.join(" ").includes("DROP DATABASE `shop`"))
    const first = ask(state.port)
    await until(() => first.answer.turn !== null)
    assert.equal(first.answer.turn?.error, "")
    assert.deepEqual(
      first.answer.turn?.servers.map(({ image, port }) => `${image} ${port}`),
      ["mysql:8.4 5000", "mysql:9 5000", "mariadb:10.11 5000", "mariadb:11 5000"],
    )
    const second = ask(state.port)
    await until(() => second.socket.readyState === "open")
    const third = ask(state.port)
    await until(() => third.socket.readyState === "open")
    await sleep(200)
    assert.equal(second.answer.turn, null)
    assert.equal(dropped().length, 0)

    // One that leaves before its turn is forgotten.
    second.socket.destroy()
    await until(() => second.socket.closed)
    first.socket.destroy()
    await until(() => third.answer.turn !== null)
    assert.equal(second.answer.turn, null)
    assert.equal(dropped().length, 4)
    assert.equal(machine.commands("run").length, 4)
    child.stdin.end()
    assert.equal(await ended, 0)
  })

  test("removes the servers when the program that started it is killed", {
    ...options,
  }, async () => {
    const machine = new Machine()
    const { child, state, ended } = machine.keep()
    await until(() => state.port !== 0)
    // What is left of the pipes of a process that is gone.
    child.stdin.destroy()
    child.stdout.destroy()
    child.stderr.destroy()
    await ended
    assert.deepEqual(machine.containers, [])
  })

  test("removes what it has started when it is stopped too early", { ...options }, async () => {
    const machine = new Machine()
    const { child, state, ended } = machine.keep({ FAKE_DOCKER_STUCK: "mariadb:11" })
    await until(() => machine.containers.length === 4)
    child.kill("SIGTERM")
    assert.equal(await ended, 1)
    assert.equal(state.port, 0)
    assert.deepEqual(machine.containers, [])
  })

  test("leaves no server when one does not start, and says why", { ...options }, async () => {
    const machine = new Machine()
    const { state, ended } = machine.keep({ FAKE_DOCKER_BROKEN: "mysql:9" })
    assert.equal(await ended, 1)
    assert.match(
      state.errors,
      /^mysql:9 did not start\. Its container is exited, out of memory\.\n/,
    )
    assert.deepEqual(machine.containers, [])
  })

  test("waits for the run of another checkout, and then has servers of its own", {
    ...options,
  }, async () => {
    const machine = new Machine()
    const first = machine.keep()
    await until(() => first.state.port !== 0)
    const second = machine.keep()
    const third = machine.keep()
    await until(() => second.state.errors !== "" && third.state.errors !== "")
    const lines = [second.state.errors, third.state.errors].sort()
    assert.deepEqual(lines, [
      "Waiting for the test servers of MySQL and MariaDB: 1 run ahead.\n",
      "Waiting for the test servers of MySQL and MariaDB: 2 runs ahead.\n",
    ])
    assert.equal(machine.commands("run").length, 4)
    // One that waits can be stopped.
    third.child.stdin.end()
    assert.equal(await third.ended, 0)
    first.child.stdin.end()
    assert.equal(await first.ended, 0)
    await until(() => second.state.port !== 0)
    assert.equal(machine.commands("run").length, 8)
    assert.equal(machine.containers.length, 4)
    second.child.stdin.end()
    assert.equal(await second.ended, 0)
  })

  test("removes what a killed keeper left, and nothing of one that runs", {
    ...options,
  }, async () => {
    const machine = new Machine()
    const gone = spawn(process.execPath, ["--eval", ""])
    await new Promise((done) => gone.on("close", done))
    machine.addContainer("postuisql-login-left", gone.pid ?? 0)
    machine.addContainer("postuisql-login-kept", process.pid)
    const { child, state, ended } = machine.keep()
    await until(() => state.port !== 0)
    assert.equal(machine.containers.includes("postuisql-login-left"), false)
    child.stdin.end()
    assert.equal(await ended, 0)
    assert.deepEqual(machine.containers, ["postuisql-login-kept"])
  })
})

describe("a file whose servers cannot be used", () => {
  /** Runs it with a keeper that gives this turn, and waits until both the file and its turn end. */
  async function runWith(turn: Turn, command: string, args: readonly string[]): Promise<string> {
    const left = { connections: 0 }
    const giving = createServer((socket) => {
      left.connections++
      socket.on("error", () => {})
      socket.on("close", () => {
        left.connections--
      })
      // The connection stays open on this side, as with the real keeper: the file must close it.
      socket.write(`${JSON.stringify(turn)}\n`)
      socket.resume()
    })
    await new Promise<void>((done) => giving.listen(0, "127.0.0.1", done))
    const address = giving.address()
    const port = typeof address === "object" ? address?.port : 0
    const child = spawn(command, args, {
      env: { ...process.env, [keeperVariable]: String(port), NODE_TEST_CONTEXT: "" },
      stdio: ["ignore", "pipe", "inherit"],
    })
    started.push(child)
    let output = ""
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString()
    })
    assert.equal(await new Promise((done) => child.on("close", done)), 1, output)
    await until(() => left.connections === 0)
    giving.close()
    return output
  }

  async function check(command: string, args: readonly string[]): Promise<void> {
    const refusal: Turn = { servers: [], error: "mysql:9 is not as it was." }
    assert.match(await runWith(refusal, command, args), /mysql:9 is not as it was\./)
    const servers = versions.map(({ image }) => ({ image, name: "none", port: 1 }))
    const output = await runWith({ servers, error: "" }, command, args)
    assert.match(output, /mysql:8\.4: .*The servers cannot be prepared\./)
  }

  test("says why and ends with Node", { timeout: 300_000 }, () =>
    check(process.execPath, [refused]),
  )

  // Compiled, a `describe` whose `before` fails does not run its `after`.
  test("says why and ends as a native executable", {
    timeout: buildLimit(300_000),
    skip: process.platform === "win32" && "the tests that use these servers do not run there",
  }, async () => {
    const executable = join(temporary, "refused.exe")
    const build = spawn(process.execPath, [buildProgram, refused, executable], { stdio: "inherit" })
    started.push(build)
    assert.equal(await new Promise((done) => build.on("close", done)), 0)
    await check(executable, [])
  })
})
