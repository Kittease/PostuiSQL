// What `program-search.ts` starts with `fork`: says whether the same program runs it.
import { basename, dirname } from "node:path"

const [, , parent] = process.argv
if (process.connected) {
  const same = process.execPath === parent
  console.log(same ? "itself" : basename(dirname(process.execPath)))
  process.disconnect?.()
}
