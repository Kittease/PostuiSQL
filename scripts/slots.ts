// A queue shared by every process of the machine, made of empty files in one directory.
//
// A process that wants a slot adds a ticket, a file named <number>-<pid>. The tickets are in order,
// and the first ones, as many as there are slots, hold a slot. Giving it back is deleting the ticket.
//
// No lock is needed, because a ticket never gets ahead of one that may already hold a slot: who adds
// a ticket looks again, and starts over when a later one exists. So of two processes that add theirs
// at the same time, the one with the earlier ticket sees the other, or was seen by it.
//
// The ticket of a process that was killed is deleted by whoever reads the queue next.
import { mkdirSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import type { Queue } from "./limits.ts"

/** How often a waiting process looks at the queue. */
const pollMs = 200

/** How often a process shows that it is still there. */
const refreshMs = 5_000

/**
 * After this long without a sign, a ticket is abandoned even if its process seems to run: the system
 * has given the number of a dead process to another one, for example after a restart.
 */
const abandonedMs = 300_000

/** How long a process waits before it says so. */
const noticeMs = 30_000

interface Ticket {
  readonly name: string
  readonly number: number
  readonly pid: number
}

/** The tickets of the queue, the first one first. */
function readTickets(directory: string): Ticket[] {
  return readdirSync(directory)
    .flatMap((name) => {
      const [, number, pid] = /^(\d+)-(\d+)$/.exec(name) ?? []
      return number && pid ? [{ name, number: Number(number), pid: Number(pid) }] : []
    })
    .sort((a, b) => a.number - b.number || a.pid - b.pid)
}

/** Whether an error of the system has this code, such as `ESRCH`. */
export function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code
}

/** Whether a process has this number. */
export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // Otherwise the process exists and belongs to another user.
    return !hasCode(error, "ESRCH")
  }
}

function isAbandoned(directory: string, ticket: Ticket): boolean {
  if (!isRunning(ticket.pid)) {
    return true
  }
  const file = statSync(join(directory, ticket.name), { throwIfNoEntry: false })
  return file !== undefined && Date.now() - file.mtimeMs > abandonedMs
}

/** Adds a ticket at the end of the queue and returns its name. */
async function addTicket(directory: string): Promise<string> {
  for (;;) {
    const name = `${(readTickets(directory).at(-1)?.number ?? 0) + 1}-${process.pid}`
    let added = true
    try {
      writeFileSync(join(directory, name), "", { flag: "wx" })
    } catch (error) {
      // This process waits for another slot at the same time.
      if (!hasCode(error, "EEXIST")) {
        throw error
      }
      added = false
    }
    if (added) {
      if (readTickets(directory).at(-1)?.name === name) {
        return name
      }
      rmSync(join(directory, name), { force: true })
    }
    await sleep(Math.random() * 20)
  }
}

/**
 * Waits for a slot, without a time limit, and returns the function that gives it back. The end of
 * the process gives it back too. Without a queue, there is nothing to wait for and nothing is written.
 *
 * @param options.noticeMs how long to wait before `options.tell` gets a line about it, once.
 * @param options.describe makes that line, from how many are ahead. By default, it is about compiles.
 */
export async function takeSlot(
  queue: Queue | null,
  options: {
    noticeMs?: number
    tell?: (line: string) => void
    describe?: (ahead: number) => string
  } = {},
): Promise<() => void> {
  if (queue === null) {
    return () => {}
  }
  const { slots, directory } = queue
  const notice = options.noticeMs ?? noticeMs
  const tell = options.tell ?? console.error
  const describe =
    options.describe ??
    ((ahead) =>
      `Waiting for a slot to compile: ${ahead} ahead, ${slots} at a time (POSTUISQL_SLOTS).`)
  mkdirSync(directory, { recursive: true })
  let ticket = await addTicket(directory)

  const refresh = setInterval(() => {
    try {
      utimesSync(join(directory, ticket), new Date(), new Date())
    } catch {
      // Somebody deleted it. While it waits, this process notices below and adds another.
    }
  }, refreshMs)
  refresh.unref()
  const giveBack = () => {
    clearInterval(refresh)
    process.off("exit", giveBack)
    rmSync(join(directory, ticket), { force: true })
  }
  process.on("exit", giveBack)

  const start = Date.now()
  let told = false
  for (;;) {
    const tickets = readTickets(directory)
    const place = tickets.findIndex(({ name }) => name === ticket)
    if (place === -1) {
      ticket = await addTicket(directory)
      continue
    }
    const abandoned = tickets.slice(0, place).filter((each) => isAbandoned(directory, each))
    for (const { name } of abandoned) {
      rmSync(join(directory, name), { force: true })
    }
    const ahead = place - abandoned.length
    if (ahead < slots) {
      return giveBack
    }
    if (!told && Date.now() - start >= notice) {
      told = true
      tell(describe(ahead))
    }
    await sleep(pollMs)
  }
}
