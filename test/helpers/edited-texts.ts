// SQL that changes edit after edit, to compare what follows the edits with what reads it all again.

/** What can change how the text around it is read. */
const pieces = [
  ..."'\"$;.-/*:=+@eE1x(\\ ",
  "--",
  "/*",
  "*/",
  "$$",
  "$a$",
  "E'",
  "'a'",
  "E'\\'",
  "''",
  "..",
  "::",
  ":a",
  "$1",
  "on",
  "at ",
  "time ",
  "zone",
  "select ",
  "from ",
  " ",
  "\n",
  "\n",
  "\n\n",
  "\t",
]

const start = `select o.id, 'a' at time zone 'utc' -- it's
from orders o; /* two
lines */ select E'a\\''
  'b' "odd ""name" $x$ body;
$x$ where a >= 1.5e3;
`

/** Numbers from 0 to 1 that are the same at each run. */
function createRandom(seed: number): () => number {
  let state = seed
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648
    return state / 2_147_483_648
  }
}

/** Texts that each come from the one before by one edit, always the same ones for a seed. */
export function* editedTexts(seed: number, count: number): Generator<string> {
  const random = createRandom(seed)
  const upTo = (limit: number) => Math.floor(random() * limit)
  let text = start
  for (let edit = 0; edit < count; edit++) {
    const from = upTo(text.length + 1)
    const removed = upTo(3) === 0 ? upTo(text.length > 400 ? 60 : 6) : 0
    const added = removed > 0 && upTo(2) === 0 ? "" : (pieces[upTo(pieces.length)] ?? "")
    text = text.slice(0, from) + added + text.slice(from + removed)
    yield text
  }
}
