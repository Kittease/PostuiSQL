import { existsSync } from "node:fs"
import { join, posix, sep } from "node:path"

/** The only module that calls Windows. */
const caller = "src/ui/windows-console.ts"

/** What it calls, for scriptc. */
const manifest = "src/ui/windows-console.ffi.json"

/**
 * The programs that open the console of Windows themselves. scriptc warns about a binding that a
 * program does not declare, so the others are built without: they read the console as scriptc does.
 */
const programs = new Set(["src/main.ts", "dist/native-check.ts", "test/programs/console-keys.ts"])

/**
 * The options that let a program call the system it is built for. Only Windows needs some.
 *
 * A project without the module that calls Windows, such as those that the tests check, gets none.
 * One that has it but lost its manifest does, so that the build fails: without the options, the
 * executable would build, and miss most keys.
 *
 * @param target what is in SCRIPTC_TARGET, or undefined to build for this machine.
 * @param root the directory of the project, where scriptc runs.
 */
export function nativeCallOptions(
  entry: string,
  target: string | undefined = process.env.SCRIPTC_TARGET,
  platform: NodeJS.Platform = process.platform,
  root = ".",
): string[] {
  const windows = target ? target.includes("windows") : platform === "win32"
  const file = posix.normalize(entry.split(sep).join("/"))
  return windows && programs.has(file) && existsSync(join(root, caller)) ? ["--ffi", manifest] : []
}
