// Edits a text in the editor the user chose, through a temporary file.
import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { EditedText, ExternalEditor, TextLanguage } from "../core/index.ts"
import { makeTemporaryFolder, removeFolder, writeNewFile } from "./disk.ts"

/** How a program ended: with a status, or stopped by a signal. */
export type ProgramEnd = {
  status: number | null
  signal: string | null
}

/** Runs the command line of an editor on a file, in the terminal, and waits until it ends. */
export type EditorRunner = (command: string, file: string) => Promise<ProgramEnd>

/** What the external editor depends on. */
export interface ExternalEditorOptions {
  platform: NodeJS.Platform
  env: Record<string, string | undefined>
  /** Tests replace it to see what is run. */
  run?: EditorRunner
  /** Where the temporary files go: the directory of the system unless given. */
  directory?: string
}

/** The temporary file of a text. Editors tell the language by the extension. */
function fileNameOf(language: TextLanguage): string {
  return language === "sql" ? "query.sql" : language === "json" ? "value.json" : "value.txt"
}

/** The status of a shell that did not find the command. */
const notFound = 127

/** Runs an editor through the shell, since a command such as `code --wait` has arguments. */
function runEditor(platform: NodeJS.Platform): EditorRunner {
  return (command, file) =>
    new Promise((resolve, reject) => {
      // Ctrl+C reaches every program of the terminal. It is for the editor, which may live on.
      const ignore = () => {}
      process.on("SIGINT", ignore)
      const child =
        platform === "win32"
          ? spawn(`${command} "${file}"`, { shell: true, stdio: "inherit" })
          : spawn("/bin/sh", ["-c", `${command} "$1"`, "sh", file], { stdio: "inherit" })
      child.on("error", (error: Error) => {
        process.off("SIGINT", ignore)
        reject(error)
      })
      child.on("close", (status: number | null, signal: string | null) => {
        process.off("SIGINT", ignore)
        resolve({ status, signal })
      })
    })
}

/** The command line of an editor, and the name of the setting or variable that decides it. */
type Choice = { command: string; decidedBy: string }

function chooseEditor(
  chosen: string | null,
  { platform, env }: Pick<ExternalEditorOptions, "platform" | "env">,
): Choice {
  const choices: Choice[] = [
    { command: chosen?.trim() ?? "", decidedBy: "editor.command" },
    { command: env.VISUAL?.trim() ?? "", decidedBy: "$VISUAL" },
    { command: env.EDITOR?.trim() ?? "", decidedBy: "$EDITOR" },
  ]
  const fallback = platform === "win32" ? "notepad" : "vi"
  return (
    choices.find(({ command }) => command !== "") ?? { command: fallback, decidedBy: "$EDITOR" }
  )
}

/** Why the text is not the one of the editor, or null when the editor ended well. */
function failureOf({ status, signal }: ProgramEnd, { command, decidedBy }: Choice): string | null {
  if (status === 0) {
    return null
  }
  // Short, because the status line of a small terminal leaves about 45 columns.
  if (status === notFound) {
    return `"${command}" was not found. Set ${decidedBy}.`
  }
  const end = status === null ? `was stopped by ${signal ?? "a signal"}` : `failed (code ${status})`
  return `Text unchanged: the editor ${end}.`
}

/**
 * Creates the external editor: the command of the settings, then `$VISUAL`, `$EDITOR`, and `vi`,
 * or `notepad` on Windows.
 */
export function createExternalEditor(options: ExternalEditorOptions): ExternalEditor {
  const { run = runEditor(options.platform), directory = tmpdir() } = options

  async function edit(
    text: string,
    chosen: string | null,
    language: TextLanguage = "sql",
  ): Promise<EditedText> {
    const choice = chooseEditor(chosen, options)
    // A folder of its own, that only the user can open: some editors write copies beside the file.
    const folder = makeTemporaryFolder(join(directory, "postuisql-"))
    try {
      const file = join(folder, fileNameOf(language))
      // Editors end the last line of a file, so it has a line break that the text does not have.
      writeNewFile(file, `${text}\n`, 0o600)
      const failure = failureOf(await run(choice.command, file), choice)
      if (failure !== null) {
        return { saved: false, reason: failure }
      }
      const edited = readFileSync(file, "utf8")
      return { saved: true, text: edited.replace(/^\uFEFF/, "").replace(/\r?\n$/, "") }
    } finally {
      removeFolder(folder)
    }
  }

  return { edit }
}
