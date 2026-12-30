// Run with: node app.ts
import { runApp } from "tui"
import { keys, setQuit, view } from "./ui.ts"

const app = runApp({ view, keys, mouse: { motion: false } })
setQuit(() => app.exit(0))
await app.done()
