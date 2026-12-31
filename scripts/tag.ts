// The files of a version that was released, taken from its tag.
import { spawnSync } from "node:child_process"
import { mkdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("..", import.meta.url))

function run(command: string, args: readonly string[]): string {
  const { status, stdout, stderr, error } = spawnSync(command, args, {
    cwd: root,
    encoding: "utf8",
  })
  if (error !== undefined || status !== 0) {
    throw new Error(`${command} ${args[0]} failed: ${error?.message ?? stderr.trim()}`)
  }
  return stdout
}

/** Writes the files of a tag in a directory, or only those below `paths`. */
export function extractTag(tag: string, directory: string, paths: readonly string[] = []): void {
  if (run("git", ["tag", "--list", tag]).trim() === "") {
    throw new Error(`The tag ${tag} is not here. Get it with: git fetch origin tag ${tag}`)
  }
  mkdirSync(directory, { recursive: true })
  const archive = join(dirname(directory), `${tag}.tar`)
  run("git", ["archive", `--output=${archive}`, tag, ...paths])
  run("tar", ["-xf", archive, "-C", directory])
}
