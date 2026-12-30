import { ignored, leftToRight, refused, rightToLeft, spaces } from "./saslprep-tables.ts"

/**
 * Normalises a password before SCRAM hashes it, so that one password typed in two ways, such as
 * `é` as one character or as two, gives one hash.
 *
 * This is SASLprep (RFC 4013) with the differences of PostgreSQL, because the server hashed the
 * password with them: a password that SASLprep refuses is used as it is, and so is an ASCII one;
 * and the characters are checked before the Unicode normalisation, not after.
 */
export function saslprep(password: string): string {
  const codes: number[] = []
  let ascii = true
  for (const character of password) {
    const code = character.codePointAt(0) ?? 0
    ascii = ascii && code < 0x80
    if (contains(spaces, code)) {
      codes.push(0x20)
    } else if (!contains(ignored, code)) {
      codes.push(code)
    }
  }
  if (ascii || codes.length === 0 || codes.some((code) => contains(refused, code))) {
    return password
  }
  if (codes.some((code) => contains(rightToLeft, code)) && !isRightToLeft(codes)) {
    return password
  }
  return codes
    .map((code) => String.fromCodePoint(code))
    .join("")
    .normalize("NFKC")
}

/** Whether a text with right-to-left characters starts and ends with one, and has no left-to-right one. */
function isRightToLeft(codes: readonly number[]): boolean {
  return (
    contains(rightToLeft, codes[0] ?? 0) &&
    contains(rightToLeft, codes[codes.length - 1] ?? 0) &&
    !codes.some((code) => contains(leftToRight, code))
  )
}

/** Searches a table of ranges, each given by its first and its last code point. */
function contains(ranges: readonly number[], code: number): boolean {
  let low = 0
  let high = ranges.length / 2 - 1
  while (low <= high) {
    const middle = (low + high) >> 1
    if (code < (ranges[middle * 2] ?? 0)) {
      high = middle - 1
    } else if (code > (ranges[middle * 2 + 1] ?? 0)) {
      low = middle + 1
    } else {
      return true
    }
  }
  return false
}
