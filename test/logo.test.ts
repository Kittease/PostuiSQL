// Checks the files of the logo: their sizes, and that each SVG stays small, clean and still for a
// reader who asks for reduced motion.
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { widthOf } from "tui"

const folder = fileURLToPath(new URL("../assets/logo/", import.meta.url))
const read = (name: string) => readFileSync(join(folder, name), "utf8")
const drawings = readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((name) =>
  name.endsWith(".svg"),
)

/** The width and the height written in the header of a PNG. */
function sizeOfPng(name: string): [number, number] {
  const bytes = readFileSync(join(folder, name))
  assert.equal(bytes.toString("latin1", 1, 4), "PNG")
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)]
}

describe("the drawings of the logo", () => {
  test("every drawing is there", () => {
    for (const name of [
      "logo.svg",
      "logo-animated.svg",
      "logo-small.svg",
      "logo-mono.svg",
      "wordmark.svg",
      "wordmark-dark.svg",
    ]) {
      assert.ok(drawings.includes(name), `${name} is missing.`)
    }
  })

  for (const name of drawings) {
    test(`${name} is small and clean`, () => {
      const svg = read(name)
      assert.ok(Buffer.byteLength(svg) < 10_000)
      assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="[\d ]+">/)
      // Nothing that an editor leaves, that GitHub blocks, or that needs a font or another file.
      assert.doesNotMatch(svg, /<(image|metadata|script|text|foreignObject|use)\b|href|url\((?!#)/)
    })
  }

  for (const name of drawings.filter((drawing) => drawing.endsWith("-animated.svg"))) {
    test(`${name} moves only when motion is welcome`, () => {
      const svg = read(name)
      const welcome = /@media \(prefers-reduced-motion: no-preference\) \{.*?\n {4}\}/s
      assert.match(svg.match(welcome)?.[0] ?? "", /animation: \w+ [\d.]+s step-end infinite/)
      assert.doesNotMatch(svg.replace(welcome, ""), /animation:|<animate/)
    })
  }

  test("the drawing in one ink names no other colour", () => {
    const svg = read("logo-mono.svg").replace(/<mask.*?<\/mask>/gs, "")
    assert.match(svg, /currentColor/)
    assert.doesNotMatch(svg, /"#[0-9a-f]+"/)
  })
})

describe("the exports of the logo", () => {
  for (const size of [32, 64, 128, 256, 512, 1024]) {
    test(`logo-${size}.png has its size`, () => {
      assert.deepEqual(sizeOfPng(`logo-${size}.png`), [size, size])
    })
  }

  test("the social preview has the size GitHub asks for", () => {
    assert.deepEqual(sizeOfPng("social-preview.png"), [1280, 640])
  })

  test("the icon has 16, 32 and 48 pixels", () => {
    const icon = readFileSync(join(folder, "favicon.ico"))
    const widths = Array.from({ length: icon.readUInt16LE(4) }, (_, at) => icon[6 + at * 16])
    assert.deepEqual(widths, [16, 32, 48])
  })

  test("the logo for a terminal has at most 6 lines of 14 columns", () => {
    const lines = read("logo.txt").trimEnd().split(/\r?\n/)
    assert.ok(lines.length <= 6)
    assert.ok(lines.every((line) => widthOf(line) <= 14))
  })
})
