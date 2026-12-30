import { posix, sep } from "node:path"

/** What `src/ui/windows-console.ts` calls in Windows, for scriptc. */
const manifest = "src/ui/windows-console.ffi.json"

/**
 * The programs that open the console of Windows themselves. scriptc warns about a binding that a
 * program does not declare, so the others are built without: they read the console as scriptc does.
 */
const programs = new Set(["src/main.ts", "dist/native-check.ts", "test/programs/console-keys.ts"])

/**
 * The options that let a program call the system it is built for. Only Windows needs some.
 *
 * @param target what is in SCRIPTC_TARGET, or undefined to build for this machine.
 */
export function nativeCallOptions(
  entry: string,
  target: string | undefined = process.env.SCRIPTC_TARGET,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const windows = target ? target.includes("windows") : platform === "win32"
  const file = posix.normalize(entry.split(sep).join("/"))
  return windows && programs.has(file) ? ["--ffi", manifest] : []
}
