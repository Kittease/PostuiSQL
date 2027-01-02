import type { Feature } from "../panel.ts"
import { mayQuit } from "./quit.ts"

/** Keeps the interface open while quitting would lose something, and asks what to do with it. */
export const quitFeature: Feature = {
  open: (app) => app.guardQuit(() => mayQuit(app)),
}
