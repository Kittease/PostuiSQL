import { join } from "node:path"

/** Where the native executable is built, relative to the root of the repository. */
export const binaryPath = join("dist", process.platform === "win32" ? "postuisql.exe" : "postuisql")
