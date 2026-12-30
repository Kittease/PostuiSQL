// Edits texts with the external editor, and prints what comes out. `TEST_EDITOR` is a command line
// that runs a script, given the name of what the script should do.
// `test/external-editor-native.test.ts` runs it with Node and as a native executable.
import { mkdirSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { createExternalEditor } from "../../src/config/external-editor.ts"
import "../helpers/whole-runtime.ts"

const program = process.env.TEST_EDITOR ?? ""
const directory = join(process.cwd(), "temporary")
mkdirSync(directory, { recursive: true })

for (const [text, action] of [
  ["select 'é漢'", "upper"],
  ["select 1;\n", "nothing"],
  ["select 1", "fail"],
] as const) {
  const editor = createExternalEditor({
    platform: process.platform,
    env: { EDITOR: `${program} ${action}` },
    directory,
  })
  const edited = await editor.edit(text, null)
  console.log(edited.saved ? `saved ${JSON.stringify(edited.text)}` : edited.reason)
  console.log(`${readdirSync(directory).length} files left`)
}
