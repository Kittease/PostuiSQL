// A workspace: a connection and all that is about it. It does not know whether it is on the screen.
import type { Rect } from "tui"
import { type ConfigProblem, isCancelled, type Services, type Settings } from "../core/index.ts"
import type { SharedStates } from "../generated/states.ts"
import { notify } from "./actions.ts"
import { editorWithMark } from "./buffers/buffers.ts"
import { explainError, guardEdits } from "./capability.ts"
import { createCommands } from "./command-line/registry.ts"
import { editorOptions } from "./editor/editor.actions.ts"
import { dialectOf } from "./engine.ts"
import { type Context, createKeymap } from "./keymap/keymap.ts"
import { applyKeyOverrides } from "./keymap/remap.ts"
import { endSearch } from "./list.actions.ts"
import type { ActionSet, App, CommandSet, Workspaces } from "./panel.ts"
import { panels } from "./panels/index.ts"
import { type AppState, createState } from "./state.ts"

/** What a workspace asks of the shell. Each member does what the one of `App` with its name does. */
export interface WorkspaceHost {
  readonly id: number
  screen: () => Rect
  redraw: () => void
  lendTerminal: (work: () => Promise<void>) => Promise<void>
  quit: () => void
  close: () => void
  guardQuit: (mayQuit: () => boolean) => void
  readonly workspaces: Workspaces
  isShown: () => boolean
  everyWorkspace: (visit: (app: App) => void) => void
}

/** A connection, or the place for one, with its state, its keys, its commands and its work. */
export interface Workspace {
  /** What its panels, actions and commands work on. */
  readonly app: App
  /** What was wrong in the keys of the settings and has been ignored. */
  readonly problems: readonly ConfigProblem[]
  /** Whether an effect is running, and does not wait for the user to answer a dialog. */
  busy: () => boolean
  /** Resolves when no effect is running, or when a dialog waits for the user. */
  idle: () => Promise<void>
}

/**
 * Creates a workspace that is not connected. Nothing runs yet.
 *
 * @param sets its actions.
 * @param commandsOfApp the commands typed after `:`.
 * @param shared the states that it has in common with the other workspaces.
 */
export function createWorkspace(
  services: Services,
  settings: Settings,
  sets: readonly ActionSet[],
  commandsOfApp: readonly CommandSet[],
  host: WorkspaceHost,
  shared: SharedStates,
): Workspace {
  const keymap = createKeymap()
  const commands = createCommands()
  const state: AppState = createState(
    settings,
    editorOptions(
      services,
      keymap,
      shared.registers,
      (error) => {
        const reason = error instanceof Error ? error.message : String(error)
        notify(
          state,
          `Copied inside PostuiSQL only. The system clipboard failed: ${reason}`,
          "error",
        )
        host.redraw()
      },
      () => state.settings.editor.autoPairs,
      () => dialectOf(state),
      (name, show) => editorWithMark(state, name, show),
    ),
    shared,
  )
  const running = new Set<Promise<void>>()
  let dialogOpened = () => {}

  async function perform(effect: () => Promise<void>): Promise<void> {
    try {
      await effect()
    } catch (error) {
      if (!isCancelled(error)) {
        notify(state, explainError(state, error), "error")
      }
    }
    host.redraw()
  }

  const busy = () => running.size > 0 && state.dialogs.length === 0

  const app: App = {
    id: host.id,
    state,
    services,
    keymap,
    commands,
    screen: host.screen,
    redraw: host.redraw,
    run: (effect) => {
      const work = perform(effect)
      running.add(work)
      void work.then(() => running.delete(work))
    },
    openDialog: (dialog) => {
      if (state.dialogs.length === 0) {
        endSearch(state)
      }
      state.dialogs = [...state.dialogs, dialog]
      // Keys typed for a panel must not go on in the dialog.
      keymap.reset()
      host.redraw()
      dialogOpened()
    },
    lendTerminal: host.lendTerminal,
    quit: host.quit,
    close: host.close,
    guardQuit: host.guardQuit,
    workspaces: host.workspaces,
    isShown: host.isShown,
    everyWorkspace: host.everyWorkspace,
  }
  for (const actions of sets) {
    for (const action of actions(app)) {
      keymap.register(guardEdits(state, action))
    }
  }
  for (const set of commandsOfApp) {
    for (const command of set(app)) {
      commands.register(command)
    }
  }
  const places = panels.map((panel): Context => `panel:${panel.id}`)
  return {
    app,
    problems: applyKeyOverrides(keymap, settings.keys, places),
    busy,
    idle: async () => {
      while (busy()) {
        const asked = new Promise<void>((resolve) => {
          dialogOpened = resolve
        })
        await Promise.race([Promise.all(running), asked])
      }
    },
  }
}
