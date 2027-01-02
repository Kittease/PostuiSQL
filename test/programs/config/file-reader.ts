// Reads files in parts, as an import does, in the home directory of the run.
import { createFileService } from "../../../src/config/file-service.ts"
import { systemEnvironment } from "../../../src/config/paths.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "parts 4 true",
  "marked a,b",
  "missing true",
  "it is not UTF-8 text",
  "closed null",
]

export async function run(): Promise<void> {
  const files = createFileService(systemEnvironment())

  const partsOf = async (path: string): Promise<string[]> => {
    const reader = await files.openReader(path)
    const parts: string[] = []
    try {
      for (let text = await reader?.read(); typeof text === "string"; text = await reader?.read()) {
        parts.push(text)
      }
    } finally {
      await reader?.close()
    }
    return parts
  }

  // Its characters have 4 bytes and 1 more comes first, so each part would cut one.
  const long = `a${"🐘".repeat(200_000)}`
  await files.writeText("~/long.csv", long)
  const parts = await partsOf("~/long.csv")
  console.log("parts", parts.length, parts.join("") === long)
  await files.writeText("~/marked.csv", "\uFEFFa,b")
  console.log("marked", ...(await partsOf("~/marked.csv")))
  console.log("missing", (await files.openReader("~/missing.csv")) === null)

  try {
    // The services only write text, so the file that is not text is a program.
    await partsOf(process.execPath)
  } catch (error) {
    console.log(error instanceof Error ? error.message.replace(process.execPath, "a program") : "")
  }

  const reader = await files.openReader("~/marked.csv")
  await reader?.close()
  console.log("closed", await reader?.read())
}
