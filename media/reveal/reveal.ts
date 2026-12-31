// Makes the whole video again: node media/reveal/reveal.ts
// It needs Docker, Google Chrome, ffmpeg and Node 24. Everything else is installed or built here.
import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"

const here = fileURLToPath(new URL(".", import.meta.url))
const root = fileURLToPath(new URL("../..", import.meta.url))

function run(cwd: string, command: string, ...args: string[]): void {
  console.log(`\n$ ${[command, ...args].join(" ")}`)
  const { status, error } = spawnSync(command, args, { cwd, stdio: "inherit" })
  if (status !== 0) {
    console.error(
      `${command} failed${error ? `: ${error.message}` : ". Its message above says why"}.`,
    )
    process.exit(1)
  }
}

if (!existsSync(`${here}node_modules`)) {
  run(here, "npm", "ci")
}
if (!existsSync(`${root}dist/postuisql`)) {
  run(root, "npm", "run", "build")
}
run(root, "npm", "run", "db:up")
run(here, "node", "record/record.ts")
run(here, "node", "record/screens.ts")
run(here, "node", "drawings/draw.ts")
run(here, "node", "render.ts")
