// How much memory is in use, for the tests that prove that rows are not kept. They also run natively.
import { basename } from "node:path"

const inNode = basename(process.execPath).startsWith("node")

let collect: (() => void) | null = null

/**
 * A module of Node that scriptc refuses to import. Its name is a parameter because scriptc 0.6.0
 * fails on a call with the name itself. A native executable never calls this.
 */
function nodeModule(name: string): unknown {
  return process.getBuiltinModule(name)
}

/** The function that makes Node free what nothing holds. */
function collector(): () => void {
  const v8 = nodeModule("node:v8") as { setFlagsFromString(flags: string): void }
  const vm = nodeModule("node:vm") as { runInNewContext(code: string): () => void }
  v8.setFlagsFromString("--expose-gc")
  return vm.runInNewContext("gc")
}

/**
 * The MB that the program holds. The memory of the process (`rss`) does not tell it: it also has what
 * Node did not free yet, which changes with the load of the machine, and what the tests before freed.
 */
export function usedMemory(): number {
  if (!inNode) {
    // A native executable frees at once what nothing holds, and counts the buffers in its heap.
    return process.memoryUsage().heapUsed / 1024 / 1024
  }
  collect ??= collector()
  collect()
  // The first one frees buffers in the background, and they still count. The next one waits for it.
  collect()
  const { heapUsed, external } = process.memoryUsage()
  return (heapUsed + external) / 1024 / 1024
}
