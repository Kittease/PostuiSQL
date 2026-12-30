// The questions asked over the panels: confirm, prompt, select and form. Each opener gives a
// promise of the answer, so that an effect can ask in the middle of its work:
//
//   app.run(async () => {
//     const password = await prompt(app, { title: "Password for shop", kind: "password" })
//     if (password !== null) { ... }
//   })
//
// One dialog is shown at a time: the next one opens when the user has answered the first.
import type { Area } from "../draw.ts"
import type { App } from "../panel.ts"
import type { AppState } from "../state.ts"
import { createList, goToItem, type ListState, setItems } from "./list.ts"

/** What the user looks at before answering, between the message and the buttons. */
export interface DialogBody {
  /** The columns it would like. */
  readonly columns: number
  /** All its rows. The keys of the dialog scroll them when they do not fit. */
  readonly rows: number
  /** Draws the rows that fit in the area, from the row `first` on. */
  readonly draw: (area: Area, first: number) => void
}

/** The part of a body that is on the screen. */
export interface BodyView {
  /** The first row in view. */
  first: number
  /** How many rows are in view. Only `drawDialog` writes it. */
  rows: number
}

/** A question answered by yes or no. */
export interface ConfirmDialog {
  readonly kind: "confirm"
  readonly serial: number
  readonly title: string
  readonly message: string
  readonly body: DialogBody | null
  readonly view: BodyView
  /** Null when there is nothing to agree to: the other button only closes the dialog. */
  readonly yes: string | null
  readonly no: string
  readonly danger: boolean
  /** Whether Enter says yes. */
  accepting: boolean
  readonly answer: (accepted: boolean) => void
}

/** Something to pick from a list or from the values of a field. */
export interface Option {
  readonly value: string
  readonly label: string
}

/** A question answered by picking from a list. */
export interface SelectDialog {
  readonly kind: "select"
  readonly serial: number
  readonly title: string
  readonly message: string
  /** The options, with their value as id. */
  readonly list: ListState
  readonly answer: (value: string | null) => void
}

/** What a field takes. The value of `toggle` is `true` or `false`. */
export type FieldKind = "text" | "password" | "integer" | "choice" | "toggle"

/** Says what is wrong with a value, or null. `values` has the other fields too. */
export type Validate = (value: string, values: Readonly<Record<string, string>>) => string | null

/** A field of a form that is open. */
export interface FieldState {
  readonly name: string
  readonly label: string
  readonly kind: FieldKind
  /** What a `choice` or a `toggle` goes through. */
  readonly options: readonly Option[]
  readonly placeholder: string
  readonly required: boolean
  readonly validate: Validate
  value: string
  /** What was wrong when the form was submitted, or an empty string. */
  error: string
}

/** Fields to fill in. A prompt is a form with one field. */
export interface FormDialog {
  readonly kind: "form"
  readonly serial: number
  readonly title: string
  readonly message: string
  readonly fields: readonly FieldState[]
  /** The index of the field with the cursor. */
  focused: number
  readonly answer: (values: Readonly<Record<string, string>> | null) => void
}

/** A question waiting for the user. */
export type Dialog = ConfirmDialog | SelectDialog | FormDialog

let opened = 0

function nextSerial(): number {
  opened++
  return opened
}

/** What `confirm` asks. */
export interface ConfirmOptions {
  readonly title: string
  /** What will happen, in a sentence or more. */
  readonly message: string
  /** What to look at before answering, such as rows. */
  readonly body?: DialogBody
  /** What the user agrees to, as a verb: `Delete`. `Yes` unless set, and null for none. */
  readonly yes?: string | null
  /** `Cancel` unless set. */
  readonly no?: string
  /** For what cannot be undone: Enter then says no, until the user moves to the other button. */
  readonly danger?: boolean
}

/** Asks a question answered by yes or no. Gives false when the user cancels. */
export function confirm(app: App, options: ConfirmOptions): Promise<boolean> {
  const { title, message, body = null, yes = "Yes", no = "Cancel", danger = false } = options
  return new Promise<boolean>((resolve) => {
    app.openDialog({
      kind: "confirm",
      serial: nextSerial(),
      title,
      message,
      body,
      view: { first: 0, rows: 0 },
      yes,
      no,
      danger,
      accepting: !danger && yes !== null,
      answer: resolve,
    })
  })
}

/** What `inform` shows. */
export interface InformOptions {
  readonly title: string
  readonly message: string
  readonly body?: DialogBody
  /** For what went wrong. */
  readonly danger?: boolean
}

/** Shows what is too long for the status line, until the user closes it. */
export async function inform(app: App, options: InformOptions): Promise<void> {
  const { title, message, body, danger } = options
  await confirm(app, { title, message, body, yes: null, no: "Close", danger })
}

/** What `select` asks. */
export interface SelectOptions {
  readonly title: string
  readonly message?: string
  /** Each value is there once. */
  readonly options: readonly Option[]
  /** The value to start on: the first one unless set. */
  readonly value?: string
}

/** Asks to pick one value. Gives null when the user cancels, and when there is nothing to pick. */
export function select(app: App, options: SelectOptions): Promise<string | null> {
  const { title, message = "", options: choices, value } = options
  if (choices.length === 0) {
    return Promise.resolve(null)
  }
  const list = createList()
  setItems(
    list,
    choices.map((option) => ({ id: option.value, label: option.label, kind: "item", depth: 0 })),
  )
  goToItem(list, choices.findIndex((option) => option.value === value) + 1)
  return new Promise<string | null>((resolve) => {
    app.openDialog({
      kind: "select",
      serial: nextSerial(),
      title,
      message,
      list,
      answer: resolve,
    })
  })
}

/** A field of a form. */
export interface FormField {
  /** The key of its value in the answer. */
  readonly name: string
  readonly label: string
  /** `text` unless set. */
  readonly kind?: FieldKind
  /** The value to start with. A `choice` starts with its first option unless set. */
  readonly value?: string
  /** For a `choice`. */
  readonly options?: readonly Option[]
  /** Shown while the field is empty. */
  readonly placeholder?: string
  /** Whether it is refused when empty. */
  readonly required?: boolean
  /** Checks a value that is not empty, when the form is submitted. */
  readonly validate?: Validate
}

/** What `form` asks. */
export interface FormOptions {
  readonly title: string
  readonly message?: string
  readonly fields: readonly FormField[]
}

const toggleOptions: readonly Option[] = [
  { value: "false", label: "no" },
  { value: "true", label: "yes" },
]

function openField(field: FormField): FieldState {
  const { name, label, kind = "text", value = "", placeholder = "", required = false } = field
  const options = kind === "toggle" ? toggleOptions : kind === "choice" ? (field.options ?? []) : []
  const known = options.length === 0 || options.some((option) => option.value === value)
  return {
    name,
    label,
    kind,
    options,
    placeholder,
    required,
    validate: field.validate ?? (() => null),
    value: known ? value : (options[0]?.value ?? ""),
    error: "",
  }
}

/**
 * Asks to fill in fields. Gives the values by the name of their field once they are all valid, or
 * null when the user cancels. Without fields, there is nothing to ask and no dialog opens.
 */
export function form(
  app: App,
  { title, message = "", fields }: FormOptions,
): Promise<Readonly<Record<string, string>> | null> {
  if (fields.length === 0) {
    return Promise.resolve({})
  }
  return new Promise<Readonly<Record<string, string>> | null>((resolve) => {
    app.openDialog({
      kind: "form",
      serial: nextSerial(),
      title,
      message,
      fields: fields.map(openField),
      focused: 0,
      answer: resolve,
    })
  })
}

/** What `prompt` asks. */
export interface PromptOptions {
  readonly title: string
  readonly message?: string
  /** `text` unless set. A `password` is masked, and hidden from agents. */
  readonly kind?: "text" | "password" | "integer"
  /** The text to start with. */
  readonly value?: string
  readonly placeholder?: string
  /** Whether an empty answer is accepted. It is refused unless set. */
  readonly optional?: boolean
  /** Says what is wrong with an answer that is not empty, or null. */
  readonly validate?: (value: string) => string | null
}

/** Asks for one line of text. Gives null when the user cancels. */
export async function prompt(app: App, options: PromptOptions): Promise<string | null> {
  const { title, message = "", kind = "text", value = "", placeholder = "" } = options
  const { optional = false, validate = () => null } = options
  const required = !optional
  const answer = await form(app, {
    title,
    message,
    fields: [{ name: "value", label: "", kind, value, placeholder, required, validate }],
  })
  return answer === null ? null : (answer.value ?? "")
}

/** The dialog shown, or null. */
export function openedDialog(state: AppState): Dialog | null {
  // Not `[0]`: the native build does not expect it to be missing.
  return state.dialogs.at(0) ?? null
}

/** The field of the form that is open which has the cursor, or null. */
export function focusedField(dialog: Dialog | null): FieldState | null {
  return dialog?.kind === "form" ? (dialog.fields.at(dialog.focused) ?? null) : null
}

/** Whether a field is typed in, rather than changed by keys. */
export function isTyped(field: FieldState): boolean {
  return field.kind !== "choice" && field.kind !== "toggle"
}

/** Takes the dialog off the screen. The next one takes its place. */
function closeDialog(state: AppState): void {
  state.dialogs = state.dialogs.slice(1)
  state.searching = null
}

/** Closes the dialog without an answer. */
export function cancelDialog(state: AppState): void {
  const dialog = openedDialog(state)
  closeDialog(state)
  if (dialog?.kind === "confirm") {
    dialog.answer(false)
  } else if (dialog?.kind === "select") {
    dialog.answer(null)
  } else if (dialog?.kind === "form") {
    dialog.answer(null)
  }
}

/** Answers a question asked by `confirm`. Does nothing when there is no such answer. */
export function answerConfirm(state: AppState, accepted: boolean): void {
  const dialog = openedDialog(state)
  if (dialog?.kind === "confirm" && (dialog.yes !== null || !accepted)) {
    closeDialog(state)
    dialog.answer(accepted)
  }
}

/** How many rows of the body are below those in view. */
export function rowsBelow({ body, view }: ConfirmDialog): number {
  return Math.max(0, (body?.rows ?? 0) - view.first - view.rows)
}

/** Moves the rows of the body in view, as far as there are some. */
export function scrollBody(dialog: ConfirmDialog, distance: number): void {
  const { view } = dialog
  const last = view.first + rowsBelow(dialog)
  view.first = Math.max(0, Math.min(view.first + distance, last))
}

/** Answers a question asked by `select`. */
export function answerSelect(state: AppState, value: string): void {
  const dialog = openedDialog(state)
  if (dialog?.kind === "select") {
    closeDialog(state)
    dialog.answer(value)
  }
}

function errorOf(field: FieldState, values: Readonly<Record<string, string>>): string {
  const value = values[field.name] ?? ""
  // Spaces can be a password, but not a name.
  const blank = field.kind === "password" ? value === "" : value.trim() === ""
  if (blank && field.required) {
    return "This cannot be empty."
  }
  if (value === "") {
    return ""
  }
  if (field.kind === "integer" && !/^[+-]?\d+$/.test(value)) {
    return "This must be a whole number."
  }
  return field.validate(value, values) ?? ""
}

/** Checks the form, then closes it with its values or goes to the first field that is wrong. */
function submitForm(state: AppState, dialog: FormDialog): void {
  const values: Record<string, string> = {}
  for (const { name, kind, value } of dialog.fields) {
    values[name] = kind === "integer" ? value.trim() : value
  }
  for (const field of dialog.fields) {
    field.error = errorOf(field, values)
  }
  const invalid = dialog.fields.findIndex((field) => field.error !== "")
  if (invalid >= 0) {
    dialog.focused = invalid
    return
  }
  closeDialog(state)
  dialog.answer(values)
}

/** Does what Enter means: presses the button or submits the form. Lists have their own Enter. */
export function acceptDialog(state: AppState): void {
  const dialog = openedDialog(state)
  if (dialog?.kind === "confirm") {
    answerConfirm(state, dialog.accepting)
  } else if (dialog?.kind === "form") {
    submitForm(state, dialog)
  }
}
