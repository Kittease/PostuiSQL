// The directories of the configuration, on this system and on Windows.
import { configLocations, systemEnvironment, userDirectory } from "../../../src/config/paths.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = ["Ada"]

export async function run(): Promise<void> {
  const system = systemEnvironment()
  const windows = {
    ...system,
    platform: "win32" as const,
    env: { USERPROFILE: "C:\\Users\\Ada" },
  }
  console.log(userDirectory(windows))
  console.log(JSON.stringify(configLocations(system)))
  console.log(JSON.stringify(configLocations(system, ".")))
}
