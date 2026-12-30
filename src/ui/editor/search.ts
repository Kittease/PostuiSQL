// The motions that look for a character in the line: `f`, `t`, `;`. What is looked for comes from
// `MotionInput`; `Vim` remembers it.
import type { TextBuffer } from "./buffer.ts"
import { clustersOf } from "./graphemes.ts"
import type { CharacterFind, Motion, MotionTarget } from "./motions.ts"

/** Goes to the `count`th match in the cursor's line, `distance` characters away or further. */
function findFrom(
  buffer: TextBuffer,
  { character, backward, till }: CharacterFind,
  count: number,
  distance: number,
): MotionTarget | undefined {
  const { line, column } = buffer.cursor
  const clusters = clustersOf(buffer.lines[line] ?? "")
  const step = backward ? -1 : 1
  let missing = count
  for (let at = column + step * distance; at >= 0 && at < clusters.length; at += step) {
    if (clusters[at] === character) {
      missing--
    }
    if (missing === 0) {
      const to = { line, column: till ? at - step : at }
      return { to, span: backward ? "exclusive" : "inclusive" }
    }
  }
  return undefined
}

/** As in vim, repeating `t` starts one character further, or it would never leave its place. */
function repeatFrom(buffer: TextBuffer, find: CharacterFind, count: number) {
  return findFrom(buffer, find, count, find.till && count === 1 ? 2 : 1)
}

/** `f`, `F`, `t` and `T`: a character of the line. Undefined when there are fewer than the count. */
export const findCharacter: Motion = (buffer, { count = 1, find }) =>
  find && findFrom(buffer, find, count, 1)

/** `;`: the last find again. */
export const repeatFind: Motion = (buffer, { count = 1, find }) =>
  find && repeatFrom(buffer, find, count)

/** `,`: the last find again, the other way. */
export const reverseFind: Motion = (buffer, { count = 1, find }) =>
  find && repeatFrom(buffer, { ...find, backward: !find.backward }, count)
