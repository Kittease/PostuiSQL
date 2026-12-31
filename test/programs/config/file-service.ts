// Writes, reads, lists and deletes files as the interface does, in the home directory of the run.
import { createFileService } from "../../../src/config/file-service.ts"
import { systemEnvironment } from "../../../src/config/paths.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  'changed "one\\ntwo\\nthree\\n"',
  'read "Zoë\\t🐘\\r\\nmore"',
  "list folder directory, out.csv file",
  "written 200000 null directory file",
  "discarded 200000",
  "missing null 0",
  "Could not save",
  "folder kept",
]

export async function run(): Promise<void> {
  const files = createFileService(systemEnvironment())
  await files.writeText("~/out/out.csv", "a longer text than the next one")
  await files.writeText("~/out/out.csv", "Zoë\t🐘\r\n")
  await files.appendText("~/out/out.csv", "more")
  await files.appendText("~/out/folder/history", "one\n", { private: true })
  await files.writeText("~/out/folder/session", "two", { private: true })
  await files.changeText("~/out/folder/history", (text) => `${text}two\n`, { private: true })
  await files.changeText("~/out/folder/history", () => null)
  await files.changeText("~/out/folder/none", () => "x")
  // As a crash would leave it.
  await files.writeText("~/out/folder/.history.lock", "")
  await files.appendText("~/out/folder/history", "three\n", { private: true })
  console.log("changed", JSON.stringify(await files.readText("~/out/folder/history")))
  console.log("read", JSON.stringify(await files.readText("~/out/out.csv")))
  const entries = await files.list("~/out")
  console.log("list", entries.map(({ name, kind }) => `${name} ${kind}`).join(", "))

  // Longer than what is written at once.
  const writer = await files.openWriter("~/parts/long.csv")
  for (let part = 0; part < 100; part++) {
    await writer.write("é🐘".repeat(500) + "x".repeat(500))
  }
  const before = await files.kindOf("~/parts/long.csv")
  await writer.finish()
  const kinds = [await files.kindOf("~/parts"), await files.kindOf("~/parts/long.csv")]
  const long = await files.readText("~/parts/long.csv")
  console.log("written", long?.length, before, ...kinds)
  const other = await files.openWriter("~/parts/long.csv")
  await other.write("short")
  await other.discard()
  console.log("discarded", (await files.readText("~/parts/long.csv"))?.length)
  console.log((await files.list("~/parts")).map(({ name }) => name).join())

  const missing = "~/nowhere/file"
  console.log("missing", await files.readText(missing), (await files.list("~/nowhere")).length)
  await files.remove(missing)

  await files.remove("~/out/out.csv")
  try {
    await files.appendText("~/out/folder", "x")
  } catch (error) {
    const message = error instanceof Error ? error.message : ""
    // On Windows, Node opens the folder and fails to write, and the native build fails to open it.
    console.log(process.platform === "win32" ? message.replace(/: E[A-Z]+: .*$/, "") : message)
  }
  try {
    await files.remove("~/out/folder")
  } catch {
    // The reason is worded differently by Node and by the native build.
    console.log("folder kept")
  }
  console.log((await files.list("~/out/folder")).map(({ name }) => name).join())
}
