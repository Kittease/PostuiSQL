import type { Command } from "../command-line/registry.ts"
import type { App } from "../panel.ts"
import { saveShown } from "../queries/save.ts"
import { openReview } from "./review.ts"

/** After the commands of the shell, before `:run`. */
export const order = 15

/** `:w`, from any panel. */
export function reviewCommands(app: App): readonly Command[] {
  return [
    {
      name: "w",
      aliases: ["write"],
      description: "save the snippet, or review the queued changes and apply them",
      run: () => {
        if (!saveShown(app)) {
          openReview(app)
        }
      },
    },
  ]
}
