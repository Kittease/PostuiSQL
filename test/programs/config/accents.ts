// Does what the app does with files under a home and a project whose path has accents, a space and
// characters outside of Latin-1: `test/config-native.test.ts` starts it there. Each step prints what
// it did or why it failed, and the next ones go on, so that one run tells everything.
import { readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join } from "node:path"
import { systemEnvFiles } from "../../../src/config/database-url.ts"
import { createExternalEditor } from "../../../src/config/external-editor.ts"
import { lockFile } from "../../../src/config/file-lock.ts"
import { createFileService } from "../../../src/config/file-service.ts"
import { configLocations, systemEnvironment } from "../../../src/config/paths.ts"
import { createProfileStore } from "../../../src/config/profiles.ts"
import { createSnippetStore, parseSnippet } from "../../../src/config/snippets.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "user profile: Zoë",
  "repository profile: Zoë",
  "read a snippet: \"select 'é漢🐘'\"",
  "remove a snippet: été/漢🐘",
  'history: "one\\ntwo\\n"',
  "lock taken: .historique é.lock, historique é",
  "lock given back: historique é",
  "lock left by a crash: historique é",
  "discarded: ",
  "removed: true true",
  "editor: \"SELECT 'É漢'\", 0 left",
  "env file: true false",
  "folder in the way: failed, Could not save",
]

/** The files and the folders below a folder, one per line. */
function tree(folder: string, indent: string): string {
  let text = ""
  for (const name of readdirSync(folder).sort()) {
    const path = join(folder, name)
    text += `${indent}${name}\n`
    if (statSync(path).isDirectory()) {
      text += tree(path, `${indent}  `)
    }
  }
  return text
}

async function step(name: string, work: () => Promise<string>): Promise<void> {
  try {
    console.log(`${name}: ${await work()}`)
  } catch (error) {
    console.log(`${name}: failed, ${error instanceof Error ? error.message : ""}`)
  }
}

export async function run(): Promise<void> {
  const system = systemEnvironment()
  const locations = configLocations(system)
  const { user, repo = "" } = locations
  const home = dirname(user)
  const files = createFileService(system)
  const names = async (folder: string) =>
    (await files.list(folder)).map((entry) => entry.name).join(", ")

  const profiles = createProfileStore({ user, repo })
  const draft = {
    name: "Zoë",
    host: "localhost",
    port: 5432,
    database: "shop",
    user: "postgres",
    sslMode: "prefer" as const,
    sslRootCert: null,
    readOnly: false,
    password: "",
  }
  await step("user profile", async () => {
    await profiles.save({ scope: "user", ...draft })
    return (await profiles.list()).value.map((profile) => profile.name).join(", ")
  })
  await step("repository profile", async () => {
    await profiles.save({ scope: "repo", ...draft })
    return (await profiles.list()).value.map((profile) => profile.name).join(", ")
  })

  const snippets = createSnippetStore(locations)
  for (const scope of ["user", "repo"] as const) {
    await step(`save a snippet, ${scope}`, async () => {
      await snippets.save(parseSnippet({ scope, name: "été" }, "select 'é漢🐘'"))
      return names(join(scope === "user" ? user : repo, "queries"))
    })
  }
  await step("read a snippet", async () =>
    JSON.stringify((await snippets.read({ scope: "repo", name: "été" })).value?.text),
  )
  await step("rename a snippet", async () => {
    await snippets.rename({ scope: "repo", name: "été" }, "été/漢🐘")
    return (await snippets.list()).value.map(({ scope, name }) => `${scope} ${name}`).join(", ")
  })
  await step("save it again", async () => {
    await snippets.save(parseSnippet({ scope: "repo", name: "été/漢🐘" }, "select 2"))
    return names(join(repo, "queries", "été"))
  })
  await step("remove a snippet", async () => {
    await snippets.remove({ scope: "user", name: "été" })
    return (await snippets.list()).value.map(({ name }) => name).join(", ")
  })

  const state = join(user, "état")
  const history = join(state, "historique é")
  await step("history", async () => {
    await files.appendText(history, "one\n", { private: true })
    await files.appendText(history, "two\n", { private: true })
    return JSON.stringify(await files.readText(history))
  })
  let giveBack = () => {}
  await step("lock taken", async () => {
    giveBack = await lockFile(history, 0o700)
    return names(state)
  })
  await step("lock given back", async () => {
    giveBack()
    return names(state)
  })
  await step("lock left by a crash", async () => {
    await files.writeText(join(state, ".historique é.lock"), "")
    await files.changeText(history, (text) => `${text}three\n`, { private: true })
    return names(state)
  })
  await step("discarded", async () => {
    const writer = await files.openWriter(join(home, "export é", "clients 漢.csv"))
    await writer.write("a")
    await writer.discard()
    return names(join(home, "export é"))
  })
  await step("removed", async () => {
    const file = join(home, "export é", "commandes 🐘.csv")
    await files.writeText(file, "a")
    const before = (await files.kindOf(file)) === "file"
    await files.remove(file)
    await files.remove(file)
    return `${before} ${(await files.kindOf(file)) === null}`
  })
  await step("editor", async () => {
    const directory = join(home, "export é")
    const editor = createExternalEditor({
      platform: system.platform,
      env: {},
      directory,
      run: async (_command, file) => {
        await files.writeText(file, readFileSync(file, "utf8").toUpperCase())
        // What some editors leave beside the file.
        await files.writeText(join(dirname(file), "copie é", "漢"), "")
        return { status: 0, signal: null }
      },
    })
    const edited = await editor.edit("select 'é漢'", null)
    const left = readdirSync(directory).length
    return `${edited.saved ? JSON.stringify(edited.text) : edited.reason}, ${left} left`
  })
  await step("env file", async () => {
    await files.writeText(".env", "A=é")
    const env = systemEnvFiles()
    return `${env.exists(join(system.cwd, ".env"))} ${env.exists(join(system.cwd, "é.env"))}`
  })
  await step("folder in the way", async () => {
    await files.writeText(join(history, "below a file"), "")
    return "saved"
  })
  // From above the home directory, where a name read wrong would make another one.
  console.log(tree(dirname(home), ""))
}
