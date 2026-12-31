// Edits texts with the external editor, and prints what comes out. `TEST_EDITOR` is a command line
// that runs a script, given the name of what the script should do.
// `test/external-editor-native.test.ts` runs it with Node and as a native executable.
import { readdirSync } from "node:fs"
import { join } from "node:path"
import { makeFolder } from "../../src/config/disk.ts"
import { createExternalEditor } from "../../src/config/external-editor.ts"
import "../helpers/whole-runtime.ts"

const program = process.env.TEST_EDITOR ?? ""
// As for a user whose name is not ASCII: the temporary files of Windows are in the home directory.
const directory = join(process.cwd(), "José 漢", "temporary")
makeFolder(directory, 0o700)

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
