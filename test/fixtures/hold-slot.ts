// Takes slots of the queue in the environment, one after the other: node hold-slot.ts <times> [ms]
//
// Prints a line when it gets a slot and one before it gives it back. Without a duration, it keeps
// the slot until its standard input ends.
import { setTimeout as sleep } from "node:timers/promises"
import { readQueue } from "../../scripts/limits.ts"
import { takeSlot } from "../../scripts/slots.ts"

const [times = "1", ms] = process.argv.slice(2)
for (let count = 0; count < Number(times); count++) {
  const giveBack = await takeSlot(readQueue())
  process.stdout.write("taken\n")
  if (ms === undefined) {
    for await (const _ of process.stdin) {
      // Nothing is sent: only the end matters.
    }
  } else {
    await sleep(Number(ms))
  }
  process.stdout.write("given back\n")
  giveBack()
}
