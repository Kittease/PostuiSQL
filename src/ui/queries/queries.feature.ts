import type { Feature } from "../panel.ts"
import { followFiles, stopFollowing } from "./files.ts"

/** Follows what other programs change in the files of the snippets, while the interface is open. */
export const queriesFeature: Feature = {
  start: followFiles,
  stop: ({ state }) => stopFollowing(state),
}
