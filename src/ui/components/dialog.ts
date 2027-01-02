// The questions asked over the panels: confirm, prompt, select and form. Each opener gives a
// promise of the answer, so that an effect can ask in the middle of its work:
//
//   app.run(async () => {
//     const password = await prompt(app, { title: "Password for shop", kind: "password" })
//     if (password !== null) { ... }
//   })
//
// One dialog is shown at a time: the next one opens when the user has answered the first.
import { isCancelled } from "../../core/index.ts"
import { wrapIndex } from "../actions.ts"
import { busy } from "../busy.ts"
import type { Area } from "../draw.ts"
import type { App } from "../panel.ts"
import type { AppState } from "../state.ts"
import { FormSuggestions, type Suggest } from "./form-suggestions.ts"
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

/**
 * What a field takes. The value of `toggle` is `true` or `false`. In `lines`, a text of several
 * lines, `Enter` starts a line and the arrows go from one to the other: `Tab` leaves the field.
 */
export type FieldKind = "text" | "lines" | "password" | "integer" | "choice" | "toggle"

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
  readonly required: (values: FormValues) => boolean
  readonly validate: Validate
  /** What can be put in it, or null when nothing is suggested. */
  readonly suggestions: FormSuggestions | null
  value: string
  /** What was wrong when the form was submitted, or an empty string. */
  error: string
}

/**
 * The values of a form, by the name of their field. Fill a `Record<string, string>` one key at a time:
 * the native check refuses an object literal passed as one, with findings in unrelated modules.
 */
export type FormValues = Readonly<Record<string, string>>

/** Something a form says below its fields. */
export interface FormNote {
  readonly level: "info" | "success" | "warning" | "error"
  /** One sentence or more. */
  readonly text: string
}

/** What a form takes from a text that is pasted or typed. */
export interface PastedFields {
  /** The new values, by the name of their field. The other fields keep theirs. */
  readonly values: FormValues
  readonly note: FormNote | null
  /** The name of the field to go to, or null to stay on the same one. */
  readonly focus: string | null
  /** Other fields for the form, with their values, when the text needs them. */
  readonly replacement?: FormReplacement
}

/** What takes the place of the fields of a form while it is open. */
export interface FormReplacement {
  readonly message: string
  readonly fields: readonly FormField[]
}

/** Something to try with the values of a form, while it stays open. */
export interface FormCheck {
  /** What it does, as in `Testing the connection`. */
  readonly label: string
  /** The names of the fields that must be valid first. Those that the form does not have are ignored. */
  readonly needs: readonly string[]
  /** Gives what the form then says. Should reject as cancelled once the signal is aborted. */
  readonly run: (values: FormValues, signal: AbortSignal) => Promise<FormNote>
}

/** Fields to fill in. A prompt is a form with one field. */
export interface FormDialog {
  readonly kind: "form"
  readonly serial: number
  readonly title: string
  /** This and the fields only change together, when a text brings others: see `FormReplacement`. */
  message: string
  fields: readonly FieldState[]
  /** The component whose keys work in this form beside those of every form, or an empty string. */
  readonly component: string
  readonly paste: (text: string, values: FormValues) => PastedFields | null
  readonly typed: (values: FormValues) => PastedFields | null
  readonly check: FormCheck | null
  /** The index of the field with the cursor. */
  focused: number
  /** Said below the fields until a value changes, or null. */
  note: FormNote | null
  /** Stops the check that is running, or null when there is none. */
  stop: (() => void) | null
  /**
   * How many times a text has filled the form, or a suggestion one of its fields: the cursors of its
   * fields then start again.
   */
  filled: number
  readonly answer: (values: FormValues | null) => void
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
  /** The same, when that depends on the other fields. It then wins over `required`. */
  readonly requiredWhen?: (values: FormValues) => boolean
  /** Checks a value that is not empty, when the form is submitted. */
  readonly validate?: Validate
  /**
   * For a `text`: what is suggested below it, when there is too much to go through with a `choice`.
   * It is asked at each change and matched with what is typed. Any other text is accepted too.
   */
  readonly suggest?: Suggest
}

/** What `form` asks. */
export interface FormOptions {
  readonly title: string
  readonly message?: string
  readonly fields: readonly FormField[]
  /** The values to start with, in place of those of the fields: a form that is asked again keeps them. */
  readonly values?: FormValues
  /** The name of the field to start on: the first one unless set. */
  readonly focus?: string
  /** What the form says from the start below its fields, such as why it is there again. */
  readonly note?: FormNote | null
  /**
   * Gives the form keys of its own: those bound in the context `component:<name>`. They must not be
   * those of every form.
   */
  readonly component?: string
  /** Fills fields from a pasted text, or gives null to paste it in the field with the cursor. */
  readonly onPaste?: (text: string, values: FormValues) => PastedFields | null
  /**
   * Does the same for what was typed, before the user goes to another field, accepts the form or
   * checks it. Null when there is nothing to take. A form that is filled is not accepted at once:
   * the user sees the values first.
   */
  readonly onTyped?: (values: FormValues) => PastedFields | null
  /** What `checkForm` runs. An action has to call it. */
  readonly check?: FormCheck
}

const toggleOptions: readonly Option[] = [
  { value: "false", label: "no" },
  { value: "true", label: "yes" },
]

/** @param given the value to start with, in place of the one of the field. */
function openField(field: FormField, given?: string): FieldState {
  const { name, label, kind = "text", placeholder = "", required = false } = field
  const value = given ?? field.value ?? ""
  const options = kind === "toggle" ? toggleOptions : kind === "choice" ? (field.options ?? []) : []
  const known = options.length === 0 || options.some((option) => option.value === value)
  return {
    name,
    label,
    kind,
    options,
    placeholder,
    required: field.requiredWhen ?? (() => required),
    validate: field.validate ?? (() => null),
    suggestions:
      kind === "text" && field.suggest !== undefined ? new FormSuggestions(field.suggest) : null,
    value: known ? value : (options[0]?.value ?? ""),
    error: "",
  }
}

/**
 * Asks to fill in fields. Gives the values by the name of their field once they are all valid, or
 * null when the user cancels. Without fields, there is nothing to ask and no dialog opens.
 */
export function form(app: App, options: FormOptions): Promise<FormValues | null> {
  const { title, message = "", fields, values = {}, focus, note = null, component = "" } = options
  const { onPaste = () => null, onTyped = () => null, check = null } = options
  if (fields.length === 0) {
    return Promise.resolve({})
  }
  return new Promise<FormValues | null>((resolve) => {
    app.openDialog({
      kind: "form",
      serial: nextSerial(),
      title,
      message,
      fields: fields.map((field) => openField(field, values[field.name])),
      component,
      paste: onPaste,
      typed: onTyped,
      check,
      focused: Math.max(
        0,
        fields.findIndex((field) => field.name === focus),
      ),
      note,
      stop: null,
      filled: 0,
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

/** Whether the field with the cursor is a text of several lines. */
export function isInLines(state: AppState): boolean {
  return focusedField(openedDialog(state))?.kind === "lines"
}

/** Stops the check that a form is running. Returns false when there is none. */
export function stopCheck(dialog: Dialog | null): boolean {
  if (dialog?.kind !== "form" || dialog.stop === null) {
    return false
  }
  dialog.stop()
  dialog.stop = null
  dialog.note = null
  return true
}

/** Forgets what the form said about its values: they are no longer the same. */
function valuesChanged(dialog: FormDialog): void {
  stopCheck(dialog)
  dialog.note = null
}

/** Changes the value of a field, as the user does. */
export function changeField(dialog: FormDialog, field: FieldState, value: string): void {
  field.value = value
  field.error = ""
  valuesChanged(dialog)
  field.suggestions?.follow(value, valuesOf(dialog))
}

/** Goes to the suggestion that many further in the field with the cursor, and lists them if needed. */
export function moveSuggestion(state: AppState, step: number): void {
  const dialog = openedDialog(state)
  const field = focusedField(dialog)
  if (dialog?.kind === "form" && field !== null) {
    field.suggestions?.move(step, field.value, valuesOf(dialog))
  }
}

/** Puts the highlighted suggestion in the field with the cursor, if there is one. */
export function takeSuggestion(dialog: FormDialog): void {
  const field = focusedField(dialog)
  const taken = field?.suggestions?.current ?? null
  if (field !== null && taken !== null) {
    changeField(dialog, field, taken.value)
    field.suggestions?.close()
    dialog.filled++
  }
}

/** Puts the cursor in a field. What was suggested in the one it leaves is closed. */
function focusField(dialog: FormDialog, index: number): void {
  focusedField(dialog)?.suggestions?.leave()
  dialog.focused = index
}

/** Gives a pasted text to the form that is open. Returns false when it has no use for it. */
export function pasteInForm(state: AppState, text: string): boolean {
  const dialog = openedDialog(state)
  if (dialog?.kind !== "form") {
    return false
  }
  const pasted = dialog.paste(text, valuesOf(dialog))
  if (pasted === null) {
    return false
  }
  fillForm(dialog, pasted)
  return true
}

/** Puts what a text says in the fields. */
function fillForm(dialog: FormDialog, pasted: PastedFields): void {
  valuesChanged(dialog)
  const { replacement } = pasted
  if (replacement !== undefined) {
    dialog.message = replacement.message
    dialog.fields = replacement.fields.map((field) => openField(field))
    dialog.focused = Math.min(dialog.focused, dialog.fields.length - 1)
  }
  for (const field of dialog.fields) {
    const value = pasted.values[field.name]
    if (value !== undefined) {
      field.value = value
      field.error = ""
    }
  }
  const focused = dialog.fields.findIndex((field) => field.name === pasted.focus)
  focusField(dialog, focused < 0 ? dialog.focused : focused)
  dialog.note = pasted.note
  dialog.filled++
}

/**
 * Fills the form from what was typed in it, when that is a text such as a URL. Returns whether it
 * did: one with a mistake changes no value, and the form only says what is wrong.
 */
function takeTyped(dialog: FormDialog): boolean {
  const typed = dialog.typed(valuesOf(dialog))
  if (typed === null) {
    return false
  }
  if (Object.keys(typed.values).length === 0) {
    dialog.note = typed.note
    return false
  }
  fillForm(dialog, typed)
  return true
}

/** Goes to another field, as many further as `step`, unless what was typed fills the form. */
export function moveField(dialog: FormDialog, step: number): void {
  if (!takeTyped(dialog)) {
    focusField(dialog, wrapIndex(dialog.focused + step, dialog.fields.length))
  }
}

/** Takes the dialog off the screen. The next one takes its place. */
function closeDialog(state: AppState): void {
  stopCheck(openedDialog(state))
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

function errorOf(field: FieldState, values: FormValues): string {
  const value = values[field.name] ?? ""
  // Spaces can be a password, but not a name.
  const blank = field.kind === "password" ? value === "" : value.trim() === ""
  if (blank && field.required(values)) {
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

function valuesOf(dialog: FormDialog): FormValues {
  const values: Record<string, string> = {}
  for (const { name, kind, value } of dialog.fields) {
    values[name] = kind === "integer" ? value.trim() : value
  }
  return values
}

/**
 * Checks fields, all of them unless `names` is given. Goes to the first one that is wrong and
 * returns false when there is one.
 */
function validate(dialog: FormDialog, values: FormValues, names?: readonly string[]): boolean {
  for (const field of dialog.fields) {
    const isChecked = names === undefined || names.includes(field.name)
    field.error = isChecked ? errorOf(field, values) : ""
  }
  const invalid = dialog.fields.findIndex((field) => field.error !== "")
  if (invalid >= 0) {
    focusField(dialog, invalid)
  }
  return invalid < 0
}

/** Checks the form, then closes it with its values or goes to the first field that is wrong. */
function submitForm(state: AppState, dialog: FormDialog): void {
  takeSuggestion(dialog)
  if (takeTyped(dialog)) {
    return
  }
  const values = valuesOf(dialog)
  if (validate(dialog, values)) {
    closeDialog(state)
    dialog.answer(values)
  }
}

/**
 * Runs the check of the form that is open, and says below its fields what came of it. A change of a
 * value, the key that cancels, and the end of the form stop it.
 */
export async function checkForm(app: App): Promise<void> {
  const dialog = openedDialog(app.state)
  if (dialog?.kind !== "form" || dialog.check === null) {
    return
  }
  const { label, needs, run } = dialog.check
  // The list would cover what the form is about to say.
  focusedField(dialog)?.suggestions?.close()
  takeTyped(dialog)
  valuesChanged(dialog)
  const values = valuesOf(dialog)
  if (!validate(dialog, values, needs)) {
    return
  }
  const stopped = new AbortController()
  dialog.stop = () => stopped.abort()
  dialog.note = { level: "info", text: `${label}…` }
  let note: FormNote
  try {
    note = await busy(app, { label }, (signal) => {
      // When the interface closes.
      signal.addEventListener("abort", () => stopped.abort())
      return run(values, stopped.signal)
    })
  } catch (error) {
    if (isCancelled(error)) {
      return
    }
    note = { level: "error", text: error instanceof Error ? error.message : String(error) }
  }
  // Once stopped, the form can already say something else.
  if (!stopped.signal.aborted) {
    dialog.stop = null
    dialog.note = note
  }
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
