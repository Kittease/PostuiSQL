// The commands of the shell: leaving, the help and the theme.
import { themeNames } from "../core/index.ts"
import { notify, setTheme } from "./actions.ts"
import type { Command } from "./command-line/registry.ts"
import { openHelp } from "./help.ts"
import type { App } from "./panel.ts"
import { openPicker } from "./theme-picker/theme-picker.ts"

/** Before those of the features. */
export const order = 10

/** The commands of the shell. */
export function shellCommands(app: App): readonly Command[] {
  const { state } = app
  return [
    {
      name: "q",
      aliases: ["quit"],
      description: "leave PostuiSQL",
      run: () => app.quit(),
    },
    {
      name: "q!",
      aliases: ["quit!"],
      description: "leave PostuiSQL and lose what is not saved",
      run: () => app.close(),
    },
    {
      name: "help",
      aliases: ["h"],
      description: "show the keys and the commands",
      run: () => openHelp(app),
    },
    {
      name: "theme",
      argument: "[name]",
      description: "change the theme, or choose one",
      run: (argument) => {
        if (argument === "") {
          openPicker(state)
          return
        }
        const name = themeNames.find((theme) => theme === argument)
        if (name === undefined) {
          notify(state, `There is no theme "${argument}". Type :theme to choose one.`, "error")
        } else {
          setTheme(state, name)
        }
      },
    },
  ]
}
