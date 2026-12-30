import type { Command } from "../command-line/registry.ts"
import type { App } from "../panel.ts"
import { openReview } from "./review.ts"

/** After the commands of the shell, before `:run`. */
export const order = 15

/** `:w`, from any panel. */
export function reviewCommands(app: App): readonly Command[] {
  return [
    {
      name: "w",
      aliases: ["write"],
      description: "review the queued changes, then apply them",
      run: () => openReview(app),
    },
  ]
}
