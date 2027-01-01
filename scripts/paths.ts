import { join } from "node:path"

const suffix = process.platform === "win32" ? ".exe" : ""

/** Where the native executable is built, relative to the root of the repository. */
export const binaryPath = join("dist", `postuisql${suffix}`)

/**
 * The environment variable with the directory that the test files of one run share. `scripts/test.ts`
 * sets it, and removes the directory at the end.
 */
export const runDirectoryVariable = "POSTUISQL_TEST_RUN_DIR"

/** Where the smoke test builds its minimal tui program, relative to the root of the repository. */
export const tuiBinaryPath = join("dist", `smoke-tui${suffix}`)

/** Where the native check builds its generated program, relative to the root of the repository. */
export const nativeCheckBinaryPath = join("dist", `native-check${suffix}`)

/** Where the smoke test builds its connection program, relative to the root of the repository. */
export const connectionBinaryPath = join("dist", `smoke-connection${suffix}`)

/** Where the smoke test builds its authentication program, relative to the root of the repository. */
export const authBinaryPath = join("dist", `smoke-auth${suffix}`)

/** Where the benchmark builds the program that it measures, relative to the root of the repository. */
export const benchBinaryPath = join("dist", `bench${suffix}`)

/** Where the benchmark builds the program for what v0.1.0 did not have, from the same root. */
export const addedBenchBinaryPath = join("dist", `bench-added${suffix}`)
