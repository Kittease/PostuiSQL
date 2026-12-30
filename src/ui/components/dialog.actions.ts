// The keys of the dialogs. While one is open, only those of its own context work.
import { wrapIndex } from "../actions.ts"
import type { Action, Binding, Mode } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import {
  acceptDialog,
  answerConfirm,
  cancelDialog,
  changeField,
  focusedField,
  isInLines,
  openedDialog,
  rowsBelow,
  scrollBody,
  stopCheck,
} from "./dialog.ts"

export const order = 25

/** Also while typing in a field. */
const always: readonly Mode[] = ["normal", "insert"]

function inConfirm(...keys: readonly string[]): Binding[] {
  return keys.map((sequence) => ({ context: "component:confirm", keys: sequence }))
}

/** Around the list of a `select`, whose own keys are those of every list. */
function inSelect(...keys: readonly string[]): Binding[] {
  return keys.map((sequence) => ({ context: "component:select", keys: sequence }))
}

function inForm(modes: readonly Mode[], ...keys: readonly string[]): Binding[] {
  return keys.map((sequence) => ({ context: "component:form", keys: sequence, modes }))
}

/** The actions of the dialogs. */
export function dialogActions({ state }: App): readonly Action[] {
  /** There are two buttons, so the next one is also the previous one. */
  function switchButton(): void {
    const dialog = openedDialog(state)
    if (dialog?.kind === "confirm" && dialog.yes !== null) {
      dialog.accepting = !dialog.accepting
    }
  }

  /** Whether there are two buttons. */
  const mayAgree = () => {
    const dialog = openedDialog(state)
    return dialog?.kind === "confirm" && dialog.yes !== null
  }

  function scroll(distance: number): void {
    const dialog = openedDialog(state)
    if (dialog?.kind === "confirm") {
      scrollBody(dialog, distance)
    }
  }

  const mayScroll = () => {
    const dialog = openedDialog(state)
    return dialog?.kind === "confirm" && (dialog.view.first > 0 || rowsBelow(dialog) > 0)
  }

  function moveField(step: number): void {
    const dialog = openedDialog(state)
    if (dialog?.kind === "form") {
      dialog.focused = wrapIndex(dialog.focused + step, dialog.fields.length)
    }
  }

  function changeValue(step: number): void {
    const dialog = openedDialog(state)
    const field = focusedField(dialog)
    if (dialog?.kind === "form" && field !== null && field.options.length > 0) {
      const at = field.options.findIndex((option) => option.value === field.value)
      const next = field.options[wrapIndex(at + step, field.options.length)]
      changeField(dialog, field, next?.value ?? field.value)
    }
  }

  const severalFields = () => {
    const dialog = openedDialog(state)
    return dialog?.kind === "form" && dialog.fields.length > 1
  }

  return [
    {
      id: "confirm.yes",
      description: "say yes",
      hint: { label: "yes", when: mayAgree },
      bindings: inConfirm("y"),
      run: () => answerConfirm(state, true),
    },
    {
      id: "confirm.no",
      description: "say no",
      hint: { label: "no", when: mayAgree },
      bindings: inConfirm("n"),
      run: () => answerConfirm(state, false),
    },
    {
      id: "confirm.down",
      description: "show the rows below",
      hint: { label: "scroll", when: mayScroll },
      bindings: inConfirm("j", "down"),
      run: ({ count }) => scroll(count),
    },
    {
      id: "confirm.up",
      description: "show the rows above",
      hint: { label: "scroll", when: mayScroll },
      bindings: inConfirm("k", "up"),
      run: ({ count }) => scroll(-count),
    },
    {
      id: "confirm.next",
      description: "go to the next button",
      hint: { label: "other button", when: mayAgree },
      bindings: inConfirm("tab", "l", "right"),
      run: switchButton,
    },
    {
      id: "confirm.previous",
      description: "go to the previous button",
      bindings: inConfirm("shift+tab", "h", "left"),
      run: switchButton,
    },
    {
      id: "form.previous-value",
      description: "take the previous value of the field",
      hint: { label: "change" },
      bindings: inForm(["normal"], "h", "left"),
      run: ({ count }) => changeValue(-count),
    },
    {
      id: "form.next-value",
      description: "take the next value of the field",
      hint: { label: "change" },
      bindings: inForm(["normal"], "l", "right", "space"),
      run: ({ count }) => changeValue(count),
    },
    {
      id: "form.next-field",
      description: "go to the next field",
      hint: { label: "next field", when: severalFields },
      bindings: [...inForm(always, "tab", "down"), ...inForm(["normal"], "j")],
      run: ({ count }) => moveField(count),
    },
    {
      id: "form.previous-field",
      description: "go to the previous field",
      bindings: [...inForm(always, "shift+tab", "up"), ...inForm(["normal"], "k")],
      run: ({ count }) => moveField(-count),
    },
    {
      id: "dialog.accept",
      description: "accept what the dialog shows",
      hint: { label: "accept", pinned: true, when: () => !isInLines(state) },
      bindings: [...inConfirm("enter"), ...inForm(always, "enter")],
      run: () => acceptDialog(state),
    },
    {
      id: "dialog.cancel",
      description: "cancel the dialog",
      hint: { label: "cancel", pinned: true },
      bindings: [
        ...inConfirm("escape", "ctrl+c"),
        ...inSelect("escape", "ctrl+c"),
        ...inForm(always, "escape", "ctrl+c"),
      ],
      run: () => {
        // What the user typed stays when only the check of a form takes too long.
        if (!stopCheck(openedDialog(state))) {
          cancelDialog(state)
        }
      },
    },
  ]
}
