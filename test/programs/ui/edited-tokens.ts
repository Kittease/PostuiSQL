// The tokens that follow the edits of a text, compared with those of the whole text.
import { EditedTokens, tokenize } from "../../../src/engines/postgresql/sql.ts"
import type { Token } from "../../../src/sql/tokenizer.ts"
import { editedTexts } from "../../helpers/edited-texts.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = ["1000 edits, 0 mistakes"]

function describe(tokens: readonly Token[]): string {
  return tokens
    .map(({ kind, text, start, end, closed }) => JSON.stringify([kind, text, start, end, closed]))
    .join("\n")
}

export async function run(): Promise<void> {
  let edits = 0
  let mistakes = 0
  for (let seed = 1; seed <= 10; seed++) {
    const edited = new EditedTokens()
    for (const text of editedTexts(seed, 100)) {
      edits++
      if (describe(edited.read(text.split("\n"))) !== describe(tokenize(text))) {
        mistakes++
        console.log(JSON.stringify(text))
      }
    }
  }
  console.log(`${edits} edits, ${mistakes} mistakes`)
}
