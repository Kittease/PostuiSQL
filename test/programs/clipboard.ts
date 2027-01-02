// Copies a text to the clipboard of this computer and reads it again. `src/config/clipboard.int.test.ts`
// runs it with Node and as a native executable, and reads the clipboard too.
import { createClipboard } from "../../src/config/clipboard.ts"
import "../helpers/whole-runtime.ts"

/** All that a clipboard could change, and longer than what a pipe takes at once. */
export const sample = "Zoë\tnaïve 漢字 🐘👩‍👩‍👧 e\u0301\r\n\n  $(x) \"q\" 'q' \\n %PATH%\n".repeat(
  4000,
)

if (process.argv[2] === "copy") {
  const { SSH_TTY: _tty, SSH_CONNECTION: _connection, ...env } = process.env
  const options = { platform: process.platform, env, terminal: null }
  await createClipboard(options).write(sample)
  // Another one, which knows nothing of what was copied.
  const found = createClipboard(options).read()
  if (found !== sample) {
    // Not the text, which could be what the user had copied.
    console.error(`Read ${found.length} characters in place of ${sample.length}.`)
    process.exitCode = 1
  }
}
