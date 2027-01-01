// Stands for the program `docker` in `test/login-servers.test.ts`. Writes each command that it gets at
// the end of the file FAKE_DOCKER_LOG, and keeps the containers as files of FAKE_DOCKER_CONTAINERS.
//
// FAKE_DOCKER_BROKEN is an image that does not start. FAKE_DOCKER_STUCK is one that never answers.
import { appendFileSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const {
  FAKE_DOCKER_LOG: log = "",
  FAKE_DOCKER_CONTAINERS: containers = "",
  FAKE_DOCKER_BROKEN: broken,
  FAKE_DOCKER_STUCK: stuck,
} = process.env
const args = process.argv.slice(2)
const [command] = args
appendFileSync(log, `${JSON.stringify(args)}\n`)

const images = ["mysql:8.4", "mysql:9", "mariadb:10.11", "mariadb:11"]
const name = args.find((arg) => arg.startsWith("postuisql-login-")) ?? ""

/** The image and the label of a container. */
function read(container: string): string[] {
  return readFileSync(join(containers, container), "utf8").split(" ")
}

if (command === "run") {
  const label = args[args.indexOf("--label") + 1]?.split("=")[1] ?? ""
  const image = args.find((arg) => images.includes(arg)) ?? ""
  writeFileSync(join(containers, name), `${image} ${label}`)
} else if (command === "rm") {
  for (const container of args.filter((arg) => arg.startsWith("postuisql-"))) {
    rmSync(join(containers, container), { force: true })
  }
} else if (command === "ps") {
  for (const container of readdirSync(containers)) {
    console.log(`${container} ${read(container)[1]}`)
  }
} else if (command === "port") {
  console.log("127.0.0.1:5000")
} else if (command === "inspect") {
  const isBroken = read(name)[0] === broken
  console.log(args.includes("{{.State.Running}}") ? !isBroken : "exited, out of memory")
} else if (command === "exec" && args.includes("ping")) {
  const [image] = read(name)
  process.exitCode = image === broken || image === stuck ? 1 : 0
} else if (command === "exec") {
  const sql = args.find((arg) => arg.startsWith("--execute=")) ?? ""
  if (sql.includes("SHOW DATABASES")) {
    console.log("mysql\nshop")
  }
}
